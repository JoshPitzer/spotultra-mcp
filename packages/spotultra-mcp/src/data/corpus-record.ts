import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { configurationConfig } from "../configuration/config.js";
import { dataConfig } from "./config.js";
import type { CorpusInstallRecord, CorpusRecords } from "./corpus-types.js";

const { corpus, npm } = dataConfig;
const encoding = configurationConfig.files.text_encoding as BufferEncoding;

async function json(root: string, file: string): Promise<unknown> {
  try { return JSON.parse(await readFile(join(root, file), encoding)); }
  catch { return undefined; }
}

export const corpusRecords: CorpusRecords = Object.freeze({
  async version(root: string) {
    const manifest = await json(root, npm.manifest) as { readonly version?: unknown } | undefined;
    return typeof manifest?.version === "string" ? manifest.version : undefined;
  },
  async read(root: string) {
    return await json(root, corpus.files.record) as CorpusInstallRecord | undefined;
  },
  async write(root: string, record: CorpusInstallRecord) {
    await writeFile(join(root, corpus.files.record), JSON.stringify(record), encoding);
  },
});
