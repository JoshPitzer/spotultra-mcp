import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { corpusExecutor } from "./support/corpus-executor.mjs";
import { executorSettings, loadOperationCorpus } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { acceptedValues, composeRequest, enumChoices, enumRefs, readCorpusEnum } from "../dist/src/requests/index.js";
import { decodeXmlResponse } from "../dist/src/execution/xml.js";

const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));
const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, new URL("./support/settings.json", import.meta.url)));
const source = id => JSON.parse(readFileSync(join(corpusRoot, id, "operation-contract", "operation-contract.json"), "utf8"));
const load = document => loadOperationContractJson(JSON.stringify(document), executorSettings.contract);
const workspace = "00000000-0000-4000-8000-000000000010";
const item = "00000000-0000-4000-8000-000000000020";
const file = { "path:workspaceGUID": workspace, "path:itemGUID": item, "path:itemRelativePath": "Files/a b/data.csv" };
function compose(id, values) {
  const contract = load(source(id));
  const enums = new Map(enumRefs(contract.sourceDocument).map(number => {
    const document = readCorpusEnum(JSON.parse(readFileSync(join(corpusRoot, "enum", String(number), "enum.json"), "utf8")), number);
    return [number, { ...document, values: acceptedValues(document), choices: enumChoices(document) }];
  }));
  return composeRequest({ contract, values, enums, limits: executorSettings.limits.requests });
}

test("transport declarations must match their contract and cannot override statuses or bodies", () => {
  for (const [id, bad] of [
    ["onelake/43", { response_status_aliases: { 206: 200 } }],
    ["onelake/43", { path_encoding: { misspelled: "segments" } }],
    ["onelake/43", { empty_response: true }],
    ["onelake/49", { zero_content_length: true }],
    ["onelake/11", { xml_root: "Bad>Name" }],
    ["onelake/11", { xml_array_items: { QueryType: "Field" } }],
    ["onelake/73", { response_xml_text: ["Blobs.Blob.Unknown"] }],
    ["fabric/343", { query_serialization: { include: "unknown" } }],
    ["fabric/343", { continuation_token_only_body: true }],
    ["fabric/14", { enforce_artifact_media_types: true }],
  ]) {
    const document = source(id);
    assert.doesNotThrow(() => load(document));
    Object.assign(document.transport, bad);
    assert.throws(() => load(document), { message: "Operation contract is invalid" }, id);
  }
});

test("bodyless DFS updates preserve path segments and send zero content length", () => {
  for (const id of ["onelake/50", "onelake/51"]) {
    const request = compose(id, { ...file, ...(id === "onelake/50" ? { "query:position": 0 } : {}) });
    assert.ok(new URL(request.url).pathname.endsWith("/Files/a%20b/data.csv"));
    assert.equal(request.body, undefined);
    assert.equal(new Headers(request.headers).get("content-length"), "0");
    assert.throws(() => compose(id, { ...file, "path:itemRelativePath": "Files/../data.csv" }));
  }
});

test("Fabric item includes are serialized in a single comma-separated parameter", () => {
  const values = { "path:workspaceId": workspace, "query:include": ["DefaultIdentity", "DefaultIdentity"] };
  const request = compose("fabric/343", values);
  assert.deepEqual(new URL(request.url).searchParams.getAll("include"), ["DefaultIdentity,DefaultIdentity"]);
});

test("XML roots, repeated elements and element text come from the loaded contract", () => {
  const contract = load(source("onelake/73"));
  const decode = xml => decodeXmlResponse(xml, contract.responseVariants[0].root, 32, contract.transport);
  const xml = "<EnumerationResults><Blobs><Blob><Name>a.csv</Name><Tags><TagSet><Tag><Key>k</Key><Value>v</Value></Tag></TagSet></Tags></Blob></Blobs></EnumerationResults>";
  const blob = decode(xml).Blobs.Blob[0];
  assert.equal(blob.Name.content, "a.csv");
  assert.deepEqual(blob.Tags.TagSet, [{ Key: "k", Value: "v" }]);
  assert.throws(() => decode(xml.replaceAll("EnumerationResults", "Other")));
});

test("Query Blob Contents streams Avro on its own 202 variant and refuses an unexpected media type", async (t) => {
  const downloads = await mkdtemp(join(tmpdir(), "query-result-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
  let media = "avro/binary";
  const requests = [];
  const bytes = Buffer.from("opaque stream");
  const executor = corpusExecutor(t, {
    corpus, downloads_root: downloads, credentials: { acquire: async () => "token" },
    fetch: async (url, init) => {
      requests.push(init.body);
      return new Response(bytes, { status: 202, headers: { "content-type": media } });
    },
  });
  t.after(() => executor.close());
  const entry = corpus.catalog.entry("onelake/11");
  const send = async () => JSON.parse((await executor.send({
    plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256,
    values: { ...file, "body:QueryType": "SQL", "body:Expression": "SELECT * FROM BlobStorage" },
  }, { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" })).text);
  const result = await send();
  assert.equal(result.http_status, 202, JSON.stringify(result));
  assert.equal(result.response_contract_status, 202);
  assert.equal(result.operation_complete, true);
  assert.deepEqual(await readFile(result.download.path), bytes);
  assert.match(String(requests[0]), /<QueryRequest>.*<Expression>SELECT \* FROM BlobStorage<\/Expression>.*<\/QueryRequest>/u);
  media = "text/html";
  assert.match(JSON.stringify(await send()), /api_response_media_type_refused/u);
});


test("metadata expands to named headers, including the preview, and an empty set sends none", () => {
  const key = "header:x-ms-meta";
  const result = compose("onelake/33", { ...file, [key]: { proof: "true", _Run2: "test 2" } });
  for (const headers of [result.headers, result.display.headers]) {
    assert.equal(headers["x-ms-meta-proof"], "true");
    assert.equal(headers["x-ms-meta-_Run2"], "test 2");
    assert.equal(Object.hasOwn(headers, "x-ms-meta"), false);
  }
  for (const values of [file, { ...file, [key]: {} }]) {
    const cleared = compose("onelake/33", values);
    assert.equal(Object.keys(cleared.headers).some(name => name.startsWith("x-ms-meta")), false);
  }
  for (const value of ["old format", null, [], { a: 1 }, { a: {} }, { a: "a", A: "b" }, { "1key": "a" }, { "a-b": "a" }, { "": "a" }, { k: "é" }, { a: "a\r\nbad: b" }, { a: " padded " }]) {
    assert.throws(() => compose("onelake/33", { ...file, [key]: value }), { code: "compose_refused" });
  }
});

test("metadata serialization applies only to the declared object header", () => {
  for (const n of [13, 14, 15, 17, 18, 23, 33]) {
    const contract = load(source("onelake/" + n));
    assert.equal(contract.transport.metadata_header, "x-ms-meta");
    assert.equal(contract.headerParameters.members.find(m => m.name === "x-ms-meta").type, "object");
  }
  const document = source("onelake/33");
  document.transport.metadata_header = "If-Match";
  assert.throws(() => load(document));
  document.transport.metadata_header = "x-ms-meta";
  document.header_parameters.members.find(m => m.name === "x-ms-meta").type = "string";
  assert.throws(() => load(document));
});

test("undelete accepts the optional deletion selector without a source path", () => {
  const name = "x-ms-undelete-source";
  const key = "header:" + name;
  const selector = "?deletionid=134418333181638432";
  assert.equal(compose("onelake/59", file).headers[name], undefined);
  assert.equal(compose("onelake/59", { ...file, [key]: selector }).headers[name], selector);
  for (const value of ["", "123", "?deletionid=", "Files/a.csv" + selector, selector + "&second=1", "?deletionid=a/b"]) {
    assert.throws(() => compose("onelake/59", { ...file, [key]: value }), { code: "compose_refused" });
  }
});
