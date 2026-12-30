import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApiOperationsRuntime } from "./support/runtime.mjs";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sourcesConfig } from "@spotultra/server-core";
import { context, corpusRoot, signal } from "./support/corpus.mjs";
import { trackingOperation } from "./support/generate.mjs";
import { expandedForm } from "./support/form-replies.mjs";

const operations = ["fabric/677", "fabric/678", "fabric/679"];
const files = ["operation-contract/operation-contract.json", "operation-contract/operation-contract-value-source.json", "operation-contract/operation-contract-value-directory.json", "what-it-does.md", "search-terms.md", "execution-identity.json"];
const workspace = "11111111-2222-4333-8444-000000000001";
const report = "11111111-2222-4333-8444-000000000002";
const payload = Buffer.from("<Report/>").toString("base64");
const refused = "PaginatedReportDefinition";
const refusal = {
  member: "body:definition.format",
  values: [refused],
  http_status: 400,
  error_code: "InvalidDefinitionFormat",
  correction: "Leave body:definition.format out of the request.",
  evidence: "evidence.md, Service behaviour",
};
const { http_status: _answered, ...unanswered } = refusal;
const failing = { ...unanswered, accepted_then_failed: true, error_code: "InvalidRequest" };
const texts = sourcesConfig.errors.service_refusal;

async function fixture(t, refusals) {
  const root = await mkdtemp(join(tmpdir(), "refusals-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "refusals-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  const index = JSON.parse(await readFile(join(corpusRoot, "index.json"), "utf8"));
  const included = [...operations, trackingOperation("status"), trackingOperation("result")];
  const ids = { fabric: Object.fromEntries(included.map((id) => [id.split("/")[1], index.ids.fabric[id.split("/")[1]]])) };
  for (const id of included) {
    await mkdir(join(root, id, "operation-contract"), { recursive: true });
    for (const file of files) await cp(join(corpusRoot, id, file), join(root, id, file));
  }
  await cp(join(corpusRoot, "enum"), join(root, "enum"), { recursive: true });
  await cp(join(corpusRoot, "planning/value-source-rules.json"), join(root, "planning/value-source-rules.json"));
  await writeFile(join(root, "index.json"), JSON.stringify({ ids }));
  await copyServiceDiagnostics(root);
  for (const id of operations) {
    const path = join(root, id, files[1]);
    const { service_refusals: _published, ...source } = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify(id === "fabric/679" && refusals !== undefined ? { ...source, service_refusals: refusals } : source));
  }
  const sent = [];
  const runtime = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" },
    fetch: async (address) => { sent.push(String(address)); return new Response(null, { status: 200 }); },
  });
  t.after(() => runtime.close());
  const pinned = (id) => ({ id});
  return {
    runtime, sent,
    form: async (id) => expandedForm(await operationHandlers.operation_form(runtime, { id }, signal)),
    call: (id, input) => operationHandlers.operation_call(runtime, { ...pinned(id), input }, signal),
  };
}

const definition = (format) => ({ ...(format === undefined ? {} : { "body:definition.format": format }), "body:definition.parts": [{ path: "report.rdl", payload, payloadType: "InlineBase64" }] });
const update = (format) => ({ "path:workspaceId": workspace, "path:paginatedReportId": report, ...definition(format) });
const sentAsIs = (reply) => assert.equal(reply.http_status, 200, JSON.stringify(reply));
const create = (format) => ({ "path:workspaceId": workspace, "body:displayName": "Monthly", ...definition(format) });

test("a corpus without service refusals loads and the form shows none", async (t) => {
  const { runtime, form } = await fixture(t);
  assert.equal(runtime.sources.status, sourcesConfig.statuses.available);
  const shown = await form("fabric/679");
  assert.equal(shown.value_sources.status, sourcesConfig.statuses.available);
  assert.equal(Object.hasOwn(shown.value_sources, "service_refusals"), false);
});

test("the form keeps the published values and lists the observed refusal apart from them", async (t) => {
  const { runtime, form } = await fixture(t, [refusal]);
  assert.equal(runtime.sources.status, sourcesConfig.statuses.available);
  const shown = await form("fabric/679");
  assert.deepEqual(shown.slots.find((slot) => slot.key === "body:definition.format").descriptor.permitted_values, [refused]);
  assert.deepEqual(shown.value_sources.service_refusals, [refusal]);
});

test("an update without a format is sent, and the explicit refused format is refused before anything is sent", async (t) => {
  const { call, sent, runtime } = await fixture(t, [refusal]);
  sentAsIs(await call("fabric/679", update()));
  assert.equal(sent.length, 1);
  sent.length = 0;
  const reply = await call("fabric/679", update(refused));
  const { values: _values, ...observed } = refusal;
  assert.equal(reply.error.code, "value_refused_by_service", JSON.stringify(reply));
  assert.equal(reply.error.message, sourcesConfig.errors.service_refusal.message);
  assert.equal(reply.requests_attempted, 0);
  assert.deepEqual(reply.refusals, [{ ...observed, value: refused, basis: sourcesConfig.errors.service_refusal.basis }]);
  for (const value of [workspace, report, payload, "report.rdl"]) assert.equal(JSON.stringify(reply).includes(value), false, value);
  const entry = runtime.catalog.entry("fabric/679");
  const invoked = await runtime.executor.invoker.compose({ plane: entry.provider, id: entry.reference_id, values: update(refused) });
  assert.equal(invoked.error?.code, "value_refused_by_service");
  assert.deepEqual(sent, []);
});

test("a value whose accepted work then fails is refused before anything is sent, without a status or a claim of a rejection", async (t) => {
  const { call, form, sent } = await fixture(t, [failing]);
  assert.deepEqual((await form("fabric/679")).value_sources.service_refusals, [failing]);
  const reply = await call("fabric/679", update(refused));
  const { values: _values, accepted_then_failed: _stated, ...observed } = failing;
  assert.equal(reply.error.code, "value_refused_by_service", JSON.stringify(reply));
  assert.equal(reply.error.message, texts.accepted.message);
  assert.deepEqual(reply.refusals, [{ ...observed, value: refused, basis: texts.accepted.basis }]);
  assert.doesNotMatch(JSON.stringify([reply.error.message, reply.refusals]), /http_status|reject/u);
  assert.deepEqual(sent, []);
});

test("a request that meets both kinds states each with its own basis under the message that is true for both", async (t) => {
  const { call, sent } = await fixture(t, [refusal, { ...failing, member: "body:definition.parts[].path", values: ["report.rdl"] }]);
  const reply = await call("fabric/679", update(refused));
  assert.equal(reply.error.message, texts.accepted.message);
  assert.deepEqual(reply.refusals.map(({ value, basis, http_status }) => [value, basis, http_status]), [[refused, texts.basis, refusal.http_status], ["report.rdl", texts.accepted.basis, undefined]]);
  assert.deepEqual(sent, []);
});

test("fabric/677 and a corpus without the key send the same format as before", async (t) => {
  const marked = await fixture(t, [refusal]);
  sentAsIs(await marked.call("fabric/677", create(refused)));
  const unmarked = await fixture(t);
  sentAsIs(await unmarked.call("fabric/679", update(refused)));
  assert.equal(marked.sent.length, 1);
  assert.equal(unmarked.sent.length, 1);
});

test("a refusal entry outside the shape degrades only that operation", async (t) => {
  const { runtime, call } = await fixture(t, [{ ...refusal, correction: undefined, http_status: "400" }]);
  assert.equal(runtime.sources.status, sourcesConfig.statuses.degraded);
  assert.deepEqual(runtime.sources.failures.map((failure) => failure.id), ["fabric/679"]);
  sentAsIs(await call("fabric/677", create()));
});
