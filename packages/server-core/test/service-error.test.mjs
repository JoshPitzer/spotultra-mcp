import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openCorpusCatalog, shared } from "../dist/src/index.js";
import { copyServiceDiagnostics } from "../../../test/support/diagnostics-fixture.mjs";
import test from "node:test";
import { diagnostics } from "./support/diagnostics.mjs";
import { loadServiceDiagnostics } from "../dist/src/assembly/diagnostics.js";
import { errorFields, refusedServiceError, serviceErrorCodes } from "../dist/src/execution/service-error.js";

const settings = JSON.parse(await readFile(new URL("../config/execution/service-errors.json", import.meta.url), "utf8"));

test("a failed call reports Microsoft's error code and message from the body and nothing from the headers", () => {
  const fields = errorFields({ status: 404, headers: { authorization: "Bearer secret", "www-authenticate": "Bearer realm=secret" }, body: { error: { code: "WorkspaceNotFound", message: "The provided workspace was not found" }, requestId: "r-1" } }, 8, diagnostics);
  assert.deepEqual(fields, { error_code: "WorkspaceNotFound", error_message: "The provided workspace was not found" });
});

test("a Kusto error reports its cause, which @message holds, before its general message", () => {
  const fields = errorFields({ status: 400, headers: {}, body: { error: { code: "General_BadRequest", message: "Request is invalid and cannot be executed.", "@message": "Syntax error: Missing expression", "@permanent": true } } }, 8, diagnostics);
  assert.deepEqual(fields, { error_code: "General_BadRequest", error_message: "Syntax error: Missing expression" });
});

test("an error whose only sentence stands in its Analysis Services details reports it without the markup, and a message of its own comes first", () => {
  const details = [{ code: "AnalysisServicesErrorCode", detail: { type: 1, value: "3241803789" } }, { code: "DetailsMessage", detail: { type: 1, value: "The value for '<oii>NoSuch</oii>' cannot be <oii>determined</oii>." } }];
  const error = { code: "DatasetExecuteQueriesError", "pbi.error": { code: "DatasetExecuteQueriesError", details } };
  const read = (body) => errorFields({ status: 400, headers: {}, body }, 8, diagnostics);
  assert.deepEqual(read({ error }), { error_code: "DatasetExecuteQueriesError", error_message: "The value for 'NoSuch' cannot be determined." });
  assert.equal(read({ error: { ...error, message: "Stated." } }).error_message, "Stated.");
  for (const other of [undefined, {}, [], [null, { code: "DetailsMessage" }, { code: "DetailsMessage", detail: { value: 5 } }]]) assert.equal("error_message" in read({ error: { code: "x", "pbi.error": { details: other } } }), false);
});

test("an overlong error message is cut to the configured size and marked", () => {
  const fields = errorFields({ status: 400, headers: {}, body: { error: { code: "Bad", message: "m".repeat(settings.message_max_bytes + 50) } } }, 8, diagnostics);
  assert.equal(Buffer.byteLength(fields.error_message), settings.message_max_bytes);
  assert.equal(fields.error_message_truncated, true);
  assert.equal(fields.error_code, "Bad");
});

test("an error response without a body reports no reason", () => {
  assert.deepEqual(errorFields({ status: 401, headers: {}, body: null }, 8, diagnostics), {});
});

test("a Fabric job instance that ended Failed reports the code and message of its failureReason", () => {
  const fields = errorFields({ status: 200, headers: {}, body: { id: "j-1", jobType: "RunNotebook", status: "Failed", failureReason: { requestId: "r-1", errorCode: "InvalidRequest", message: "Notebook content is empty" } } }, 8, diagnostics);
  assert.deepEqual(fields, { error_code: "InvalidRequest", error_message: "Notebook content is empty" });
});

test("a refused call keeps the actual HTTP status, the service's body, its code and the request ids the service sent, apart from each other", () => {
  const body = { requestId: "00000000-0000-0000-0000-000000000000", errorCode: "InvalidInput", moreDetails: [{ errorCode: "InvalidParameter", message: "The UseCallerIdentity field is required." }], message: "The request has an invalid input" };
  const text = JSON.stringify(body);
  const refused = refusedServiceError({ status: 400, headers: { "x-ms-request-id": "00000000-0000-0000-0000-000000000001", "x-ms-error-code": "InvalidInput", "content-type": "application/json" }, body, raw_text: text }, { json_max_depth: 8 }, diagnostics);
  assert.deepEqual(refused, { http_status: 400, error_code: "InvalidInput", error_message: "The request has an invalid input", error_text: text, request_ids: { "x-ms-request-id": "00000000-0000-0000-0000-000000000001" } });
});

test("a refused call gives the request and activity ids under the configured header names, whatever their case", () => {
  const refused = refusedServiceError({ status: 500, headers: { RequestId: "00000000-0000-0000-0000-000000000002", ActivityId: "00000000-0000-0000-0000-000000000003" }, body: null }, { json_max_depth: 8 }, diagnostics);
  assert.deepEqual(refused, { http_status: 500, request_ids: { requestid: "00000000-0000-0000-0000-000000000002", activityid: "00000000-0000-0000-0000-000000000003" } });
});

test("a refused call keeps the service's whole error text, however long", () => {
  const text = JSON.stringify({ errorCode: "InvalidInput", message: "x".repeat(300000) });
  const refused = refusedServiceError({ status: 400, headers: {}, body: JSON.parse(text), raw_text: text }, { json_max_depth: 8 }, diagnostics);
  assert.equal(refused.error_text, text);
  assert.equal(refused.error_text_truncated, undefined);
});

test("provider mappings are immutable and cannot authorize new error selectors or disclose arbitrary headers", async () => {
  assert.ok(Object.isFrozen(diagnostics) && Object.isFrozen(diagnostics.detail_codes[0]));
  for (const change of [
    doc => { doc.code_headers.push("authorization"); },
    doc => { doc.id_headers.push("set-cookie"); },
    doc => { doc.code_paths.unshift("name"); },
    doc => { doc.message_paths.push("credential.value"); },
    doc => { doc.detail_codes[0].list = "other"; },
    doc => { doc.analysis_services.code_member = "__proto__"; },
    doc => { doc.analysis_services.error_path = ["credential"]; },
  ]) {
    const value = structuredClone(diagnostics);
    change(value);
    await assert.rejects(loadServiceDiagnostics(async () => JSON.stringify(value, null, 2) + "\n"), { code: "service_errors_invalid" });
  }
  const response = { status: 404, headers: { authorization: "secret", "x-ms-error-code": "ViaHeader" },
    body: { error: { code: "First", details: [{code: "OData"}] }, errorCode: "Second", moreDetails: [{errorCode:"Fabric"}] } };
  assert.deepEqual(serviceErrorCodes(response, 8, diagnostics), ["First", "Second", "Fabric", "OData", "ViaHeader"]);
  const refused = refusedServiceError(response, { json_max_depth: 8 }, diagnostics);
  assert.equal(refused.error_code, "First");
  assert.ok(!JSON.stringify(refused).includes("secret"));
});

test("missing or invalid Microsoft diagnostics prevent loading and other read errors propagate", async () => {
  const invalid = { code: "service_errors_invalid" };
  await assert.rejects(loadServiceDiagnostics(async () => { throw Object.assign(new Error("absent"), { code: "ENOENT" }); }), invalid);
  for (const text of ["", "not json", "{}"]) await assert.rejects(loadServiceDiagnostics(async () => text), invalid);
  await assert.rejects(loadServiceDiagnostics(async () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); }), { code: "EACCES" });
});

test("catalog startup requires the approved Microsoft diagnostics file before loading sources", async t => {
  const root = await mkdtemp(join(tmpdir(), "required-diagnostics-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = () => openCorpusCatalog({ corpus_root: root });
  const invalid = { code: "service_errors_invalid" };
  await writeFile(join(root, "index.json"), JSON.stringify({ ids: { fabric: { 1: {} } } }));
  await mkdir(join(root, "fabric/1/operation-contract"), { recursive: true });
  const identity = { plane: "Fabric", spotultra_id: "1", operation: "Things_List", execution_identity: "either" };
  await writeFile(join(root, "fabric/1/operation-contract/operation-contract.json"), JSON.stringify({
    document: "operation-contract", ...identity, method: "GET", host: "api.fabric.microsoft.com", path: "/v1/things",
  }));
  await writeFile(join(root, "fabric/1/execution-identity.json"), JSON.stringify({
    document: "operation-execution-identity", ...identity, delegated_scopes: { kind: "unspecified" },
  }));
  await writeFile(join(root, "fabric/1/what-it-does.md"), "Lists things.");
  await writeFile(join(root, "fabric/1/search-terms.md"), "things");
  await assert.rejects(open(), invalid);
  await copyServiceDiagnostics(root);
  await open();
  await writeFile(join(root, shared.corpus.service_errors), "{}");
  await assert.rejects(open(), invalid);
});
