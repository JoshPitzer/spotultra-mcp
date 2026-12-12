import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { catalogConfig } from "./config.js";

const { errors } = catalogConfig;

export type CorpusReader = (relativePath: string, maxBytes: number) => Promise<string>;

export function corpusFile(...segments: string[]): string {
  return segments.join(shared.paths.separator);
}

export function decodeText(bytes: Buffer): string {
  return bytes.toString(shared.text.encoding as BufferEncoding);
}

function corpusTarget(root: string, relativePath: string): string {
  const base = resolve(root);
  const target = resolve(base, relativePath);
  if (!target.startsWith(base + sep)) throw new ApiOperationsError(errors.path_invalid.code, errors.path_invalid.message);
  return target;
}

export async function readCorpusBytes(root: string, relativePath: string): Promise<Buffer> {
  return readFile(corpusTarget(root, relativePath));
}

export function createCorpusReader(root: string): CorpusReader {
  return async (relativePath, maxBytes) => {
    const bytes = await readCorpusBytes(root, relativePath);
    if (bytes.byteLength > maxBytes) throw new ApiOperationsError(errors.file_too_large.code, errors.file_too_large.message);
    return decodeText(bytes);
  };
}
