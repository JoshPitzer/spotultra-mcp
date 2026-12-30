import assert from "node:assert/strict";
import { Agent } from "undici";
import test, { after } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { ApiOperationsError } from "../dist/src/index.js";
import { createOperationTransport, heldBody } from "../dist/src/execution/transport.js";

const dispatcher = new Agent();
after(() => dispatcher.close());

function setup({ fetch, credentials } = {}) {
  const observation = { attempted: 0, successful_write_response: false, downloads: [] };
  const input = { providers: { service: { origins: ["https://api.example"], resource: "resource" } }, credentials: credentials ?? { acquire: async () => "token" }, limits: {}, fetch };
  return { observation, dispatch: createOperationTransport(input, {}, "delegated", observation, true, () => dispatcher) };
}
const request = { method: "POST", url: "https://api.example/items", headers: {}, body: "{}" };

test("credential and response decoding failures retain write observation timing", async () => {
  const denied = setup({ credentials: { acquire: async () => { throw Error(); } }, fetch: () => assert.fail("not sent") });
  await assert.rejects(denied.dispatch(request), { code: "delegated_identity_unavailable" });
  const explained = setup({ credentials: { acquire: async () => { throw new ApiOperationsError("sign_in_needed", "Run the sign-in."); } }, fetch: () => assert.fail("not sent") });
  await assert.rejects(explained.dispatch(request), (error) => {
    assert.deepEqual([error.code, error.details], ["delegated_identity_unavailable", { resource: "resource", cause: "sign_in_needed", message: "Run the sign-in." }]);
    return true;
  });
  await assert.rejects(denied.dispatch(request), (error) => {
    assert.deepEqual(error.details, { resource: "resource" });
    return true;
  });
  assert.equal(denied.observation.attempted, 0);
  assert.equal(denied.observation.write_attempted, undefined);
  let state;
  state = setup({ fetch: async () => {
    assert.equal(state.observation.attempted, 1);
    assert.equal(state.observation.write_attempted, true);
    assert.equal(state.observation.write_response_status, undefined);
    return new Response("invalid", { headers: { "content-type": "application/json" } });
  } });
  await assert.rejects(state.dispatch(request), { code: "api_response_invalid" });
  assert.equal(state.observation.write_response_status, 200);
  assert.equal(state.observation.successful_write_response, true);
});

test("response representations retain media and failed-response behavior", async () => {
  for (const [status, media, content, expected] of [
    [200, "Application/Problem+JSON; charset=utf-8", '{"ok":true}', { ok: true }],
    [200, "application/xml", "<ok/>", "<ok/>"],
    [400, "text/plain", "refused", "refused"],
    [200, "application/octet-stream", "bytes", Buffer.from("bytes")],
  ]) {
    const state = setup({ fetch: async () => new Response(content, { status, headers: { "content-type": media } }) });
    assert.deepEqual((await state.dispatch(request)).body, expected);
  }
});

test("a successful Office body is kept as the bytes the service sent, and an XML body is text whatever the letter case and parameters of its type", async () => {
  const packaged = Buffer.from([0x50, 0x4b, 3, 4, 0xff, 0xfe]);
  for (const [media, content] of [["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", packaged], ["Text/XML ; charset=utf-8", "<ok/>"], ["application/Atom+XML;type=entry", "<ok/>"]]) {
    const state = setup({ fetch: async () => new Response(content, { headers: { "content-type": media } }) });
    assert.deepEqual((await state.dispatch(request)).body, content, media);
  }
});

test("download ownership detaches caller cancellation and forwards stream cancellation", async () => {
  let cancelled;
  const control = new AbortController();
  let sentSignal;
  const response = new Response(new ReadableStream({ cancel(reason) { cancelled = reason; } }), { headers: { "content-type": "application/octet-stream" } });
  const state = setup({ fetch: async (_url, sent) => { sentSignal = sent.signal; return response; } });
  const result = await state.dispatch(request, control.signal, { download: () => true });
  assert.equal(state.observation.downloads[0], result.body);
  control.abort();
  assert.equal(sentSignal.aborted, false);
  await result.body.cancel("finished");
  assert.equal(cancelled, "finished");
  assert.equal(heldBody(new Response(null)), null);
});

test("an invalid content length and HEAD suppression cancel bodies after recording response status", async () => {
  for (const head of [false, true]) {
    let cancelled = false;
    const state = setup({ fetch: async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { "content-length": head ? "2" : "invalid" } }) });
    const pending = state.dispatch({ ...request, method: head ? "HEAD" : "POST" });
    if (head) assert.equal((await pending).body, null);
    else await assert.rejects(pending, { code: "api_response_too_large" });
    assert.equal(cancelled, true);
    assert.equal(state.observation.last_status, 200);
  }
});

test("abort during acquisition prevents dispatch and permission updates retain their timing", async () => {
  const control = new AbortController();
  const state = setup({ credentials: { acquire: async () => { control.abort(); return "token"; }, granted: async () => ["read"] }, fetch: () => assert.fail("not sent") });
  await assert.rejects(state.dispatch(request, control.signal), { code: "operation_cancelled" });
  assert.deepEqual(state.observation.granted, ["read"]);
  assert.equal(state.observation.attempted, 0);
});

test("an operation that declares Accept is sent without the JSON default, and every other one with it", async () => {
  const { loadOperationContractJson } = await import("../dist/src/contracts/index.js");
  const { executorSettings } = await import("../dist/src/index.js");
  const { responseOverlay } = await import("../dist/src/execution/wire.js");
  const document = { document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Rows_Query", method: "POST", path: "/v1/rows", host: "api.fabric.microsoft.com", response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "binary" } }] } };
  const load = (value) => loadOperationContractJson(JSON.stringify(value), executorSettings.contract);
  const declared = load({ ...document, header_parameters: { members: [{ name: "Accept", type: "string", required: false }] } });
  const sent = [];
  const { dispatch } = setup({ fetch: async (_url, init) => { sent.push(new Headers(init.headers).get("accept")); return Response.json({}); } });
  await dispatch(request, undefined, responseOverlay(declared));
  await dispatch({ ...request, headers: { accept: "application/x-rows" } }, undefined, responseOverlay(declared));
  await dispatch(request, undefined, responseOverlay(load(document)));
  assert.deepEqual(sent, [null, "application/x-rows", "application/json"]);
});

test("only the read named as the result is sent the first request's Accept, whatever intake a read passes", async () => {
  const { resultAccept } = await import("../dist/src/execution/wire.js");
  const contract = { headerParameters: { members: [{ name: "Accept" }] } };
  const reads = { status: { id: "status" }, result: { id: "result" } };
  const intake = { download: () => false, final: () => false };
  for (const [first, expected] of [[{ Accept: "application/x-rows", "x-other": "kept" }, "application/x-rows"], [{}, null]]) {
    const sent = [];
    const { dispatch } = setup({ fetch: async (url, init) => { sent.push([String(url), init.method, init.body, Object.fromEntries(init.headers)]); return Response.json({}); } });
    const tracked = resultAccept(contract, { ...request, headers: first }, reads.result, dispatch);
    for (const given of [undefined, intake]) {
      for (const read of [reads.status, reads.result]) await tracked(request, undefined, given, read);
    }
    const headers = (accept) => ({ authorization: "Bearer token", ...(accept === null ? {} : { accept }) });
    const wire = (accept) => [request.url, request.method, request.body, headers(accept)];
    assert.deepEqual(sent, [wire("application/json"), wire(expected), wire("application/json"), wire(expected)]);
  }
});

test("a downloaded body keeps its Response reachable until the body is read", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc");
  let reference;
  const body = (() => {
    const response = new Response(JSON.stringify({ value: [1, 2, 3] }));
    reference = new WeakRef(response);
    return heldBody(response);
  })();
  for (let round = 0; round < 3; round += 1) { collect(); await new Promise((resolve) => setImmediate(resolve)); }
  assert.notEqual(reference.deref(), undefined);
  assert.deepEqual(JSON.parse(await new Response(body).text()), { value: [1, 2, 3] });
});
