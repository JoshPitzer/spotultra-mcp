import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createQueryCapability } from "../../dist/src/capability.js";
import { installFetch } from "../../../../../test/support/process.mjs";
import { context, ids } from "./config.mjs";
import { corpus } from "./corpus.mjs";

export const address = "https://trd-abc123.z4.kusto.fabric.microsoft.com";
export const database = { id: ids.resource, type: "KQLDatabase", workspaceId: ids.workspace, displayName: "Sales events", properties: { queryServiceUri: address } };
export const csv = (text) => ({ state: "answered", is_error: false, content: [{ type: "resource", resource: { text } }, { type: "text", text: "Query returned rows." }] });
export const texts = (value, is_error = false) => ({ state: "answered", is_error, content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });
export const lost = (details = {}) => ({ state: "failed", sent: true, code: "upstream_unavailable", message: "The connection closed.", details: { execution_outcome: "not_established", ...details } });

export async function place(t, prefix) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const home = await mkdtemp(join(tmpdir(), prefix));
  cleanup.defer(() => rm(home, { recursive: true, force: true }));
  return { home, cleanup };
}

export async function harness(t, { answer = () => csv("n\n1\n"), respond = () => Response.json({}), item = () => Response.json(database), acquire = async () => "token", previous } = {}) {
  const { home, cleanup } = previous ?? await place(t, "query-");
  const calls = [];
  const requests = [];
  const acquired = [];
  installFetch(async (url, init) => {
    const request = { url: String(url), method: init.method, headers: new Headers(init.headers), body: init.body === undefined ? undefined : JSON.parse(init.body), signal: init.signal };
    requests.push(request);
    return request.method === "GET" ? item(request) : respond(request);
  });
  cleanup.defer(() => installFetch());
  const open = async () => {
    const capability = await createQueryCapability({
      corpus, downloads_root: join(home, "query"), uncertain_root: join(home, "runs"),
      credentials: { acquire: async (resource) => { acquired.push(resource); return acquire(resource); } },
      upstream_tools: { call: async (request, signal) => { calls.push(request); return answer(request, signal); } },
    });
    cleanup.defer(() => capability.close());
    return capability;
  };
  const capability = await open();
  const run = (language, query, more = {}, signal = new AbortController().signal) => capability.run({ language, ...ids, query, ...more }, context, signal);
  const read = (result, more = {}, as = context) => capability.read({ result, ...more }, as, new AbortController().signal);
  return { home, cleanup, open, capability, run, read, calls, requests, acquired };
}
