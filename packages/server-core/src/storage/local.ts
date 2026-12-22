import { constants, type BigIntStats } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { LocalFile, OperationFileReader } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { interleave } from "../shared/interleave.js";
import { storageConfig } from "./config.js";
import { refuse } from "./files.js";

const { errors, local } = storageConfig;
const resolution = errors.resolution;

interface Refusal {
  readonly code: string;
  readonly message: readonly string[];
}

type Target = Readonly<Record<string, Refusal>>;

function refused(target: Target, reason: string, path: string, filesystemCode?: string): never {
  const cause = target[reason]!;
  throw new ApiOperationsError(cause.code, interleave(cause.message, [path]), { reason, ...(filesystemCode === undefined ? {} : { filesystem_code: filesystemCode }) });
}

async function attempt<T>(target: Target, path: string, work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
    const cause = Object.entries(resolution.causes).find(([, codes]) => code !== undefined && codes.includes(code))?.[0];
    return refused(target, cause ?? resolution.fallback, path, code);
  }
}

function notAFile(path: string): never {
  return refuse({ code: errors.file_not_a_file.code, message: interleave(errors.file_not_a_file.message, [path]) });
}

function changed(): never {
  return refuse({ code: shared.codes.file_changed, message: errors.file_changed });
}

function revision(facts: BigIntStats): string {
  return [facts.dev, facts.ino, facts.size, facts.mtimeNs, facts.ctimeNs].join(local.shown_separator);
}

function shown(path: string): string {
  return path.split(sep).join(local.shown_separator);
}

export function createFileReader(root: string | undefined): OperationFileReader {
  function inside(location: string): string | undefined {
    if (root === undefined) return undefined;
    const path = relative(root, location);
    return isAbsolute(path) || path.split(sep)[0] === local.parent_step ? undefined : shown(path);
  }
  async function located(reference: string, target: Target): Promise<string> {
    if (reference.length === 0 || reference.length > local.max_path_length) refused(target, resolution.absent, reference);
    if (isAbsolute(reference)) return resolve(reference);
    if (root === undefined) return refused(resolution.root, resolution.unconfigured, reference);
    await attempt(resolution.root, root, () => stat(root));
    return resolve(root, reference);
  }
  async function described(location: string, sentFrom: string): Promise<LocalFile> {
    const facts = await attempt(resolution.file, location, () => stat(location, { bigint: true }));
    if (!facts.isFile()) notAFile(location);
    const path = inside(location);
    return { path: path ?? location, destination: path ?? shown(relative(sentFrom, location)), location, bytes: Number(facts.size), revision: revision(facts) };
  }
  async function find(reference: string): Promise<LocalFile> {
    const location = await located(reference, resolution.file);
    return described(location, dirname(location));
  }
  async function* list(reference: string): AsyncGenerator<LocalFile | undefined> {
    const top = await located(reference, resolution.folder);
    if (!(await attempt(resolution.folder, top, () => stat(top))).isDirectory()) refused(resolution.folder, resolution.absent, top);
    const folders = [top];
    while (folders.length) {
      const folder = folders.pop()!;
      yield undefined;
      for (const entry of await attempt(resolution.folder, folder, () => readdir(folder, { withFileTypes: true }))) {
        const location = join(folder, entry.name);
        if (entry.isFile()) { yield await described(location, dirname(top)); continue; }
        if (entry.isDirectory()) folders.push(location);
        yield undefined;
      }
    }
  }
  return Object.freeze({
    find, list,
    async *chunks(location: string, signal?: AbortSignal, start?: number, expectedRevision?: string): AsyncGenerator<Uint8Array> {
      const found = await find(location);
      signal?.throwIfAborted();
      const handle = await attempt(resolution.file, location, () => open(location, constants.O_RDONLY | constants.O_NONBLOCK));
      try {
        const opened = revision(await handle.stat({ bigint: true }));
        if (opened !== found.revision || expectedRevision !== undefined && opened !== expectedRevision) changed();
        yield* handle.createReadStream({ highWaterMark: local.chunk_bytes, ...(start === undefined ? {} : { start }), ...(signal === undefined ? {} : { signal }) });
      } finally { await handle.close(); }
    },
  });
}
