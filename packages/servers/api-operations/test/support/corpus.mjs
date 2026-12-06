import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApiOperationsRuntime } from "../../dist/src/index.js";

const settings = JSON.parse(readFileSync(new URL("./settings.json", import.meta.url), "utf8"));

export const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, import.meta.url));

if (!existsSync(join(corpusRoot, "index.json"))) throw new Error(settings.missing.replace("{path}", corpusRoot).replace("{variable}", settings.corpus_environment_variable));

export const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
export const signal = new AbortController().signal;
export const corpusSweep = { timeout: settings.corpus_sweep_timeout_ms };
export const sleep = async () => {};

export function readCorpusJson(...names) {
  return JSON.parse(readFileSync(join(corpusRoot, ...names), "utf8"));
}

export function json(body, status = 200, headers = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers } });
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
