import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { corpusExecutor } from "./support/corpus-executor.mjs";
import { loadOperationCorpus } from "../dist/src/index.js";

const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));
const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, new URL("./support/settings.json", import.meta.url)));
const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const workspace = "00000000-0000-4000-8000-000000000010";

async function executorFor(t, answers) {
  if (!existsSync(join(corpusRoot, "index.json"))) throw new Error(settings.missing.replace("{path}", corpusRoot).replace("{variable}", settings.corpus_environment_variable));
  const downloads = await mkdtemp(join(tmpdir(), "throttle-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
  let index = 0;
  const executor = corpusExecutor(t, { corpus, downloads_root: downloads, credentials: { acquire: async () => "token" }, fetch: async () => answers[Math.min(index++, answers.length - 1)]() });
  const entry = corpus.catalog.entry("fabric/113");
  const send = () => executor.send({ plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256, values: { "path:workspaceId": workspace } }, context);
  return { send, sent: () => index };
}

const throttled = (headers) => () => new Response(JSON.stringify({ errorCode: "RequestBlocked" }), { status: 429, headers: { "content-type": "application/json", ...headers } });
const answered = () => new Response(JSON.stringify({ id: workspace, displayName: "Sales", description: "", type: "Workspace" }), { status: 200, headers: { "content-type": "application/json" } });

test("a request the tenant throttles with a stated wait is sent again after that wait, as often as it asks", async (t) => {
  const { send, sent } = await executorFor(t, [throttled({ "retry-after": "1" }), throttled({ "retry-after": "1" }), answered]);
  const started = Date.now();
  const reply = await send();
  assert.equal(reply.outcome, "succeeded", reply.text);
  assert.equal(JSON.parse(reply.text).response.data.displayName, "Sales");
  assert.equal(sent(), 3);
  assert.ok(Date.now() - started >= 1900);
});

test("a request the tenant throttles without saying how long to wait is returned as before", async (t) => {
  const { send, sent } = await executorFor(t, [throttled({}), answered]);
  const reply = await send();
  assert.equal(reply.outcome, "refused");
  assert.equal(JSON.parse(reply.text).http_status, 429);
  assert.equal(sent(), 1);
});
