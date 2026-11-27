import { constants, type BigIntStats } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { LocalFile, OperationFileReader } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { storageConfig } from "./config.js";
import { refuse } from "./files.js";

const { errors, local } = storageConfig;
const resolution = errors.resolution;

type Target = Readonly<Record<string, { readonly code: string; readonly message: string }>>;

function refused(target: Target, reason: string, filesystemCode?: string): never {
  const cause = target[reason]!;
  throw new ApiOperationsError(cause.code, cause.message, { reason, ...(filesystemCode === undefined ? {} : { filesystem_code: filesystemCode }) });
}

function failed(target: Target, error: unknown): never {
  const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
  const cause = Object.entries(resolution.causes).find(([, codes]) => code !== undefined && codes.includes(code))?.[0];
  return refused(target, cause ?? resolution.fallback, code);
}

async function attempt<T>(target: Target, work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) { return failed(target, error); }
}

function holds(folder: string, path: string): boolean {
  return path === folder || path.startsWith(folder + sep);
}

function revision(facts: BigIntStats): string {
  return [facts.dev, facts.ino, facts.size, facts.mtimeNs, facts.ctimeNs].join(local.shown_separator);
}

export function createFileReader(root: string | undefined): OperationFileReader {
  const configured = root === undefined ? [] : [resolve(root)];
  async function base(): Promise<string> {
    if (root === undefined) refused(resolution.root, resolution.unconfigured);
    return attempt(resolution.root, () => realpath(root));
  }
  async function resolved(folder: string, path: string, target: Target): Promise<string> {
    try { return await realpath(path); }
    catch (error) {
      if (![folder, ...configured].some((within) => holds(within, resolve(path)))) refuse(errors.file_outside);
      return failed(target, error);
    }
  }
  async function find(reference: string): Promise<LocalFile> {
    return findWithin(await base(), reference);
  }
  async function findWithin(folder: string, reference: string): Promise<LocalFile> {
    if (reference.length === 0 || reference.length > local.max_path_length) refused(resolution.file, resolution.absent);
    const file = await resolved(folder, isAbsolute(reference) ? reference : join(folder, reference), resolution.file);
    if (!file.startsWith(folder + sep)) refuse(errors.file_outside);
    const facts = await attempt(resolution.file, () => stat(file, { bigint: true }));
    if (!facts.isFile()) refuse(errors.file_not_a_file);
    return { path: relative(folder, file).split(sep).join(local.shown_separator), location: file, bytes: Number(facts.size), revision: revision(facts) };
  }
  async function* list(reference: string): AsyncGenerator<LocalFile | undefined> {
    const folder = await base();
    if (reference.length > local.max_path_length) refused(resolution.folder, resolution.absent);
    const within = await resolved(folder, isAbsolute(reference) ? reference : join(folder, reference), resolution.folder);
    if (within !== folder && !within.startsWith(folder + sep)) refuse(errors.file_outside);
    if (!(await attempt(resolution.folder, () => stat(within))).isDirectory()) refused(resolution.folder, resolution.absent);
    const folders = [within];
    while (folders.length) {
      const next = folders.pop()!;
      const directory = await resolved(folder, next, resolution.folder);
      if (directory !== next) refuse(errors.file_outside);
      yield undefined;
      for (const entry of await attempt(resolution.folder, () => readdir(directory, { withFileTypes: true }))) {
        if (entry.isFile()) yield await findWithin(folder, join(directory, entry.name));
        else {
          if (entry.isDirectory()) folders.push(join(directory, entry.name));
          yield undefined;
        }
      }
    }
  }
  return Object.freeze({
    find, list,
    async *chunks(location: string, signal?: AbortSignal, start?: number, expectedRevision?: string): AsyncGenerator<Uint8Array> {
      const found = await find(location);
      if (found.location !== location) refuse(errors.file_outside);
      signal?.throwIfAborted();
      const handle = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = await handle.stat({ bigint: true });
        if (!opened.isFile()) refuse(errors.file_not_a_file);
        const checked = await find(location);
        if (checked.location !== location) refuse(errors.file_outside);
        if (revision(opened) !== checked.revision || expectedRevision !== undefined && checked.revision !== expectedRevision) refuse({ code: shared.codes.file_changed, message: errors.file_changed });
        yield* handle.createReadStream({ highWaterMark: local.chunk_bytes, ...(start === undefined ? {} : { start }), ...(signal === undefined ? {} : { signal }) });
      } finally { await handle.close(); }
    },
  });
}
