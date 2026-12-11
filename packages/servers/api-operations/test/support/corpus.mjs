import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApiOperationsRuntime } from "../../dist/src/runtime.js";

import { context, json, sleep } from "./fixtures.mjs";

export { context, json, signal, sleep } from "./fixtures.mjs";

const settings = JSON.parse(readFileSync(new URL("./settings.json", import.meta.url), "utf8"));

export const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, import.meta.url));

if (!existsSync(join(corpusRoot, "index.json"))) throw new Error(settings.missing.replace("{path}", corpusRoot).replace("{variable}", settings.corpus_environment_variable));

export const corpusSweep = { timeout: settings.corpus_sweep_timeout_ms };

export function readCorpusJson(...names) {
  return JSON.parse(readFileSync(join(corpusRoot, ...names), "utf8"));
}

export async function corpusRuntime(t, fetch, extra = {}) {
  const downloads = await mkdtemp(join(tmpdir(), "corpus-downloads-"));
  const runtime = await createApiOperationsRuntime({ corpus_root: corpusRoot, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch, sleep, wait: sleep, ...extra });
  t.after(async () => { await runtime.close(); await rm(downloads, { recursive: true, force: true }); });
  return runtime;
}

let shared;

export async function sharedRuntime(fetch = async () => json({ error: { code: "NotStubbed" } }, 404)) {
  if (shared === undefined) {
    const downloads = await mkdtemp(join(tmpdir(), "corpus-downloads-"));
    shared = await createApiOperationsRuntime({ corpus_root: corpusRoot, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch, sleep, wait: sleep });
  }
  return shared;
}
