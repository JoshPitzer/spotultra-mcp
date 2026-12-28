import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { corpusExecutor } from "./support/corpus-executor.mjs";
import { loadOperationCorpus } from "../dist/src/index.js";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const read = (path) => readJson(new URL(path, import.meta.url));
const settings = read("./support/settings.json");
const limit = read("../config/execution/downloads.json").file_in_reply_max_bytes;
const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, new URL("./support/settings.json", import.meta.url)));
const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const uuid = "00000000-0000-4000-8000-000000000010";
const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });

const fileReads = corpus.catalog.list().filter((entry) => entry.effect === "read" && entry.retired === undefined).map((entry) => ({ entry, contract: readJson(join(corpusRoot, entry.id, "operation-contract", "operation-contract.json")) }))
  .filter(({ contract }) => contract.method === "GET" && contract.response?.variants.some((variant) => variant.status === 200 && variant.root?.type === "binary" && variant.private_artifact_output === undefined)
    && Object.keys(contract).every((key) => key !== "query_parameters" && key !== "header_parameters") && contract.path_parameters?.members.every((member) => member.type === "string"));

async function send(t, { entry, contract }, body, mediaType, extra = {}) {
  const downloads = await mkdtemp(join(tmpdir(), "file-in-reply-"));
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.defer(() => rm(downloads, { recursive: true, force: true }));
  const executor = corpusExecutor(t, { corpus, downloads_root: downloads, credentials: { acquire: async () => "token" }, fetch: async () => new Response(body, { status: 200, headers: { "content-type": mediaType } }) });
  cleanup.defer(() => executor.close());
  const values = Object.fromEntries(contract.path_parameters.members.map((member) => [`path:${member.name}`, uuid]));
  const reply = await executor.send({ plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256, values, ...extra }, context);
  assert.equal(reply.outcome, "succeeded", `${entry.id}: ${reply.text}`);
  const result = JSON.parse(reply.text);
  assert.deepEqual(await readFile(result.download.path), Buffer.from(body));
  return { result, executor };
}

const office = "application/vnd.openxmlformats-officedocument.";
for (const [mediaType, ending] of [[`${office}spreadsheetml.sheet`, ".xlsx"], [`${office}wordprocessingml.document`, ".docx"], [`${office}presentationml.presentation`, ".pptx"], ["application/pdf", ".pdf"], ["text/csv", ".csv"], ["multipart/related; boundary=part", ".mhtml"], ["application/xml", ".xml"], ["application/octet-stream", ".bin"]]) {
  test(`a file sent as ${mediaType} is saved with the ending ${ending} and stays out of the reply`, async (t) => {
    const { result } = await send(t, fileReads[0], "content", mediaType);
    assert.equal(extname(result.download.path), ending);
    assert.equal(result.response, undefined);
  });
}

test("the corpus has several operations that declare a file", () => {
  assert.ok(fileReads.length > 1, JSON.stringify(fileReads.map(({ entry }) => entry.id)));
});

for (const operation of fileReads) {
  test(`${operation.entry.id}: what arrives decides whether a declared file is also in the reply`, async (t) => {
    const document = { parts: [{ path: "a.json", rows: [1, null, "é"] }] };
    const json = JSON.stringify(document);
    const { result, executor } = await send(t, operation, json, "application/json; charset=utf-8");
    assert.deepEqual(result.response.data, document);
    const again = JSON.parse((await executor.read({ result: result.result }, context)).text);
    assert.deepEqual(again.response.data, document);
    for (const [body, mediaType] of [["a,b\n1,2", "text/csv"], ["not json", "application/json"], ["<a/>", "application/xml"], [Buffer.from([0, 255, 1]), "application/octet-stream"], [JSON.stringify("x".repeat(limit)), "application/json"]]) {
      assert.equal((await send(t, operation, body, mediaType)).result.response, undefined, mediaType);
    }
    const cut = (await send(t, operation, JSON.stringify("x".repeat(5000)), "application/json", { max_bytes: 1000 })).result;
    assert.equal(cut.response.data, null);
    assert.equal(cut.truncated, true);
  });
}
