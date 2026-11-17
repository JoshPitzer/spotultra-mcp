import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { LocalFile, OperationFileReader } from "../ports/index.js";
import { storageConfig } from "./config.js";
import { refuse } from "./files.js";

const { errors, local } = storageConfig;

async function resolved(path: string, failure: { readonly code: string; readonly message: string }): Promise<string> {
  try { return await realpath(path); }
  catch { return refuse(failure); }
}

export function createFileReader(root: string | undefined): OperationFileReader {
  async function base(): Promise<string> {
    if (root === undefined) refuse(errors.file_folder_missing);
    return resolved(root, errors.file_folder_missing);
  }
  async function find(reference: string): Promise<LocalFile> {
    const folder = await base();
    if (reference.length === 0 || reference.length > local.max_path_length) refuse(errors.file_missing);
    const file = await resolved(isAbsolute(reference) ? reference : join(folder, reference), errors.file_missing);
    if (!file.startsWith(folder + sep)) refuse(errors.file_outside);
    const facts = await stat(file);
    if (!facts.isFile()) refuse(errors.file_not_a_file);
    return { path: relative(folder, file).split(sep).join(local.shown_separator), location: file, bytes: facts.size };
  }
  async function list(reference: string): Promise<readonly LocalFile[]> {
    const folder = await base();
    if (reference.length > local.max_path_length) refuse(errors.folder_missing);
    const within = await resolved(isAbsolute(reference) ? reference : join(folder, reference), errors.folder_missing);
    if (within !== folder && !within.startsWith(folder + sep)) refuse(errors.file_outside);
    if (!(await stat(within)).isDirectory()) refuse(errors.folder_missing);
    const entries = await readdir(within, { recursive: true, withFileTypes: true });
    const found = await Promise.all(entries.filter((entry) => entry.isFile()).map((entry) => find(join(entry.parentPath, entry.name))));
    return found.sort((left, right) => left.path < right.path ? -local.order_step : left.path > right.path ? local.order_step : 0);
  }
  return Object.freeze({
    find, list,
    chunks(location: string): AsyncIterable<Uint8Array> {
      return createReadStream(location, { highWaterMark: local.chunk_bytes });
    },
  });
}
