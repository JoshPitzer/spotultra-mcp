import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { configurationConfig } from "../configuration/config.js";
import { dataConfig } from "./config.js";
import type { CorpusFiles } from "./corpus-types.js";

const { files: settings } = dataConfig.corpus;
const { algorithm, encoding } = configurationConfig.files.digest;

async function digest(path: string): Promise<string> {
  return createHash(algorithm).update(await readFile(path)).digest(encoding as "hex");
}

export async function corpusFiles(root: string): Promise<CorpusFiles> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const paths = entries.filter((entry) => !entry.isDirectory()).map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => relative(root, path) !== settings.record).sort();
  const digests: string[] = [];
  for (let start = 0; start < paths.length; start += settings.read_at_once) {
    digests.push(...await Promise.all(paths.slice(start, start + settings.read_at_once).map(digest)));
  }
  return Object.fromEntries(paths.map((path, index) => [relative(root, path).split(sep).join(settings.separator), digests[index]!]));
}

export function changedFiles(before: CorpusFiles, after: CorpusFiles): readonly string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path]).sort();
}
