import { constants, type BigIntStats } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { LocalFile, OperationFileReader } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { storageConfig } from "./config.js";
import { refuse } from "./files.js";

const { errors, local } = storageConfig;

async function resolved(path: string, failure: { readonly code: string; readonly message: string }): Promise<string> {
  try { return await realpath(path); }
  catch { return refuse(failure); }
}

function revision(facts: BigIntStats): string {
  return [facts.dev, facts.ino, facts.size, facts.mtimeNs, facts.ctimeNs].join(local.shown_separator);
}

export function createFileReader(root: string | undefined): OperationFileReader {
  async function base(): Promise<string> {
    if (root === undefined) refuse(errors.file_folder_missing);
    return resolved(root, errors.file_folder_missing);
  }
  async function find(reference: string): Promise<LocalFile> {
    return findWithin(await base(), reference);
  }
  async function findWithin(folder: string, reference: string): Promise<LocalFile> {
    if (reference.length === 0 || reference.length > local.max_path_length) refuse(errors.file_missing);
    const file = await resolved(isAbsolute(reference) ? reference : join(folder, reference), errors.file_missing);
    if (!file.startsWith(folder + sep)) refuse(errors.file_outside);
    const facts = await stat(file, { bigint: true });
    if (!facts.isFile()) refuse(errors.file_not_a_file);
    return { path: relative(folder, file).split(sep).join(local.shown_separator), location: file, bytes: Number(facts.size), revision: revision(facts) };
  }
  async function* list(reference: string): AsyncGenerator<LocalFile | undefined> {
    const folder = await base();
    if (reference.length > local.max_path_length) refuse(errors.folder_missing);
    const within = await resolved(isAbsolute(reference) ? reference : join(folder, reference), errors.folder_missing);
    if (within !== folder && !within.startsWith(folder + sep)) refuse(errors.file_outside);
    if (!(await stat(within)).isDirectory()) refuse(errors.folder_missing);
    const folders = [within];
    while (folders.length) {
      const next = folders.pop()!;
      const directory = await resolved(next, errors.folder_missing);
      if (directory !== next) refuse(errors.file_outside);
      yield undefined;
      for (const entry of await readdir(directory, { withFileTypes: true })) {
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
