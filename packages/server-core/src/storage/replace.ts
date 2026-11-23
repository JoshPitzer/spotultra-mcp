import { link, mkdir, open, readdir, readFile, rename, rm, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { shared } from "../shared/config.js";
import { randomHex } from "../shared/digest.js";
import { pattern } from "../shared/pattern.js";
import { storageConfig } from "./config.js";
import { exists, missing, refuse } from "./files.js";

const { errors, replace } = storageConfig;
const segmentName = pattern(shared.patterns.safe_filename);

export interface ReplacingWriter {
  readonly root: string;
  path(location: readonly string[]): string;
  write(location: readonly string[], content: string | Uint8Array | AsyncIterable<string | Uint8Array>): Promise<string>;
  clear(folder: readonly string[]): Promise<void>;
  remove(folder: readonly string[]): Promise<void>;
  make(folder: readonly string[]): Promise<string>;
  append(location: readonly string[], content: string): Promise<string>;
  read(location: readonly string[]): Promise<string | undefined>;
  list(folder: readonly string[]): Promise<readonly string[]>;
  create(location: readonly string[], content: string): Promise<boolean>;
  delete(location: readonly string[]): Promise<void>;
}

function located(root: string, location: readonly string[]): string {
  if (location.some((segment) => !segmentName.test(segment) || segment === shared.paths.current_segment || segment === shared.paths.parent_segment)) refuse(errors.answer_location_invalid);
  return join(root, ...location);
}

async function* pieces(content: string | Uint8Array | AsyncIterable<string | Uint8Array>): AsyncIterable<string | Uint8Array> {
  if (typeof content === "string" || content instanceof Uint8Array) yield content;
  else yield* content;
}

export function createReplacingWriter(root: string): ReplacingWriter {
  return Object.freeze({
    root,
    path: (location: readonly string[]) => located(root, location),
    async write(location: readonly string[], content: string | Uint8Array | AsyncIterable<string | Uint8Array>): Promise<string> {
      const target = located(root, location);
      await mkdir(dirname(target), { recursive: true });
      const temporary = join(dirname(target), replace.temporary_prefix + randomHex(replace.temporary_bytes) + replace.temporary_suffix);
      const handle = await open(temporary, replace.open_flag);
      try {
        for await (const piece of pieces(content)) await handle.appendFile(piece);
      } catch (error) {
        await handle.close();
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
      await handle.close();
      await rename(temporary, target);
      return target;
    },
    async clear(folder: readonly string[]): Promise<void> {
      const directory = located(root, folder);
      let entries;
      try { entries = await readdir(directory, { withFileTypes: true }); }
      catch (error) { if (missing(error)) return; throw error; }
      for (const entry of entries) if (entry.isFile()) await unlink(join(directory, entry.name));
    },
    async remove(folder: readonly string[]): Promise<void> {
      await rm(located(root, folder), { recursive: true, force: true });
    },
    async make(folder: readonly string[]): Promise<string> {
      const directory = located(root, folder);
      await mkdir(directory, { recursive: true });
      return directory;
    },
    async append(location: readonly string[], content: string): Promise<string> {
      const target = located(root, location);
      await mkdir(dirname(target), { recursive: true });
      const handle = await open(target, replace.append_flag);
      try {
        await handle.appendFile(content, replace.encoding as BufferEncoding);
        await handle.datasync();
      } finally { await handle.close(); }
      return target;
    },
    async read(location: readonly string[]): Promise<string | undefined> {
      try { return await readFile(located(root, location), replace.encoding as BufferEncoding); }
      catch (error) { if (missing(error)) return undefined; throw error; }
    },
    async create(location: readonly string[], content: string): Promise<boolean> {
      const target = located(root, location);
      await mkdir(dirname(target), { recursive: true });
      const temporary = join(dirname(target), replace.temporary_prefix + randomHex(replace.temporary_bytes) + replace.temporary_suffix);
      const handle = await open(temporary, replace.open_flag);
      try {
        await handle.appendFile(content, replace.encoding as BufferEncoding);
        await handle.datasync();
      } finally { await handle.close(); }
      try {
        await link(temporary, target);
        return true;
      } catch (error) {
        if (exists(error)) return false;
        throw error;
      } finally { await unlink(temporary).catch(() => undefined); }
    },
    async delete(location: readonly string[]): Promise<void> {
      try { await unlink(located(root, location)); }
      catch (error) { if (!missing(error)) throw error; }
    },
    async list(folder: readonly string[]): Promise<readonly string[]> {
      try { return (await readdir(located(root, folder))).filter((name) => !name.startsWith(replace.temporary_prefix)).sort(); }
      catch (error) { if (missing(error)) return []; throw error; }
    },
  });
}
