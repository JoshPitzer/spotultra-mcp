import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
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
  return Object.freeze({
    async find(reference: string): Promise<LocalFile> {
      if (root === undefined) refuse(errors.file_folder_missing);
      if (reference.length === 0 || reference.length > local.max_path_length) refuse(errors.file_missing);
      const folder = await resolved(root, errors.file_folder_missing);
      const file = await resolved(isAbsolute(reference) ? reference : join(folder, reference), errors.file_missing);
      if (!file.startsWith(folder + sep)) refuse(errors.file_outside);
      const facts = await stat(file);
      if (!facts.isFile()) refuse(errors.file_not_a_file);
      return { path: relative(folder, file).split(sep).join(local.shown_separator), location: file, bytes: facts.size };
    },
    chunks(location: string): AsyncIterable<Uint8Array> {
      return createReadStream(location, { highWaterMark: local.chunk_bytes });
    },
  });
}
