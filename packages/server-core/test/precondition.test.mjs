import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mock } from "node:test";
import test from "node:test";
import { resolved } from "./support/resolved.mjs";

const json = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const errors = await json("../config/lifecycle/errors.json");
const names = (await json("../config/execution/results.json")).precondition;
const origin = "https://api.fabric.microsoft.com";

mock.module(new URL("../dist/src/execution/compose.js", import.meta.url).href, {
  exports: {
    composeResolved: (_input, operation, values) => ({
      method: operation.contract.method,
      url: origin + operation.contract.path.replace(/\{(\w+)\}/g, (_whole, name) => values[`path:${name}`]),
      headers: {},
    }),
  },
});

const { preconditionRequest } = await import("../dist/src/execution/lifecycle.js");
const { evidence } = await import("../dist/src/execution/executor/result.js");

const limits = { max_continuation_token_bytes: 2048 };
const values = { "path:workspaceId": "w1", "path:itemId": "i1" };
const workspace = [{ from: "path:workspaceId", to: "path:workspaceId" }];
const item = [...workspace, { from: "path:itemId", to: "path:itemId" }];

const shapes = [
  {
    label: "member read",
    read: { id: "10", path: "/v1/workspaces/{workspaceId}/items/{itemId}", bindings: item, header: "Etag" },
    write: { id: "11", method: "POST", path: "/v1/workspaces/{workspaceId}/items/{itemId}/roles" },
    url: `${origin}/v1/workspaces/w1/items/i1`,
  },
  {
    label: "collection",
    read: { id: "20", path: "/v1/workspaces/{workspaceId}/items/{itemId}/roles", bindings: item, header: "ETag" },
    write: { id: "21", method: "PUT", path: "/v1/workspaces/{workspaceId}/items/{itemId}/roles" },
    url: `${origin}/v1/workspaces/w1/items/i1/roles`,
  },
  {
    label: "same resource",
    read: { id: "30", path: "/v1/workspaces/{workspaceId}/policy", bindings: workspace, header: "ETag" },
    write: { id: "31", method: "PUT", path: "/v1/workspaces/{workspaceId}/policy" },
    url: `${origin}/v1/workspaces/w1/policy`,
  },
];

function contract(id, method, path, concurrency = null) {
  return { plane: "Fabric", spotultraId: id, method, path, concurrency, responseVariants: [{ status: 200, lifecycle: { kind: "terminal" } }] };
}

test("resolved operations preserve the contract and catalog identity with independent enum maps", () => {
  const value = contract("40", "PUT", "/v1/workspaces/{workspaceId}/policy");
  const first = resolved(value);
  const second = resolved(value);
  const other = resolved(contract("41", "GET", value.path));
  assert.equal(first.contract, value);
  assert.equal(second.contract, value);
  assert.deepEqual(first.entry, { provider: "fabric", reference_id: "40", contract_sha256: "sha-40" });
  assert.deepEqual(other.entry, { provider: "fabric", reference_id: "41", contract_sha256: "sha-41" });
  assert.ok(first.enums instanceof Map);
  assert.ok(second.enums instanceof Map);
  assert.notEqual(first.enums, second.enums);
  assert.equal(first.enums.size, 0);
  assert.equal(second.enums.size, 0);
  first.enums.set("role", ["reader"]);
  assert.equal(second.enums.size, 0);
});

function setup(shape, etag, answer, lifecycle = limits) {
  const policy = { kind: "etag", read: { plane: "Fabric", spotultraId: shape.read.id, bindings: shape.read.bindings, etag }, apply: { location: "header", name: "If-Match" } };
  const operations = new Map([
    [shape.read.id, resolved(contract(shape.read.id, "GET", shape.read.path))],
    [shape.write.id, resolved(contract(shape.write.id, shape.write.method, shape.write.path, policy))],
  ]);
  const resolver = { load: async (_provider, id) => operations.get(id), providerForPlane: (plane) => plane.toLowerCase() };
  const sent = [];
  const dispatch = async (request) => { sent.push(request); return answer; };
  const operation = operations.get(shape.write.id);
  const prepare = (headers = {}) => preconditionRequest({ lifecycle }, resolver, operation, { method: shape.write.method, url: origin + shape.write.path, headers, body: "{}" }, values, {}, dispatch);
  return { operation, sent, prepare };
}

const header = (shape) => ({ source: "header", name: shape.read.header });
const answered = (headers, body = null) => ({ status: 200, headers, body });

test("the shipped ETag budget remains independent of paging-token size", async () => {
  const { lifecycle } = await json("../config/execution/settings.json");
  const shape = shapes[0];
  for (const size of [8192, 8193]) {
    const value = '"' + "e".repeat(size - 2) + '"';
    const { prepare } = setup(shape, header(shape), answered({ etag: value }), lifecycle);
    if (size === 8192) assert.equal((await prepare()).precondition.etag, value);
    else await assert.rejects(prepare(), { code: errors.etag_unavailable });
  }
});

for (const shape of shapes) {
  test(`${shape.label}: a quoted etag header reaches If-Match byte for byte, read from the bound GET`, async () => {
    const value = "\"abc==\"";
    const { sent, prepare } = setup(shape, header(shape), answered({ [shape.read.header.toLowerCase()]: value }));
    const prepared = await prepare();
    assert.equal(prepared.request.headers["If-Match"], value);
    assert.deepEqual(sent.map((request) => [request.method, request.url]), [["GET", shape.url]]);
  });

  test(`${shape.label}: a weak etag is passed through unchanged`, async () => {
    const { prepare } = setup(shape, header(shape), answered({ [shape.read.header]: "W/\"x\"" }));
    assert.equal((await prepare()).request.headers["If-Match"], "W/\"x\"");
  });

  test(`${shape.label}: a read without the etag header refuses with etag_unavailable and sends no write`, async () => {
    const { sent, prepare } = setup(shape, header(shape), answered({}));
    await assert.rejects(prepare(), { code: errors.etag_unavailable });
    assert.deepEqual(sent.map((request) => request.method), ["GET"]);
  });

  test(`${shape.label}: a caller-set If-Match refuses with etag_override_refused`, async () => {
    const { prepare } = setup(shape, header(shape), answered({ [shape.read.header]: "\"server\"" }));
    await assert.rejects(prepare({ "if-match": "\"caller\"" }), { code: errors.etag_override_refused });
  });

  test(`${shape.label}: an etag read from a response body path is applied`, async () => {
    const { prepare } = setup(shape, { source: "response", path: "response:properties.etag" }, answered({}, { properties: { etag: "\"body==\"" } }));
    const prepared = await prepare();
    assert.equal(prepared.request.headers["If-Match"], "\"body==\"");
    assert.equal(prepared.precondition.etag, "\"body==\"");
  });

  test(`${shape.label}: the reply records the etag applied and the operation it was read from`, async () => {
    const { operation, prepare } = setup(shape, header(shape), answered({ [shape.read.header]: "\"abc==\"" }));
    const { precondition } = await prepare();
    const reply = evidence({ operation, policy: {}, linked: {}, precondition }, { response: { status: 200, headers: {}, body: null }, complete: true, outcome: "completed" });
    assert.deepEqual(reply[names.member], { [names.applied]: true, [names.etag]: "\"abc==\"", [names.plane]: "fabric", [names.id]: shape.read.id });
    assert.equal(reply.id, shape.write.id);
  });
}

test("a write without a precondition sends no read and its reply carries no precondition member", async () => {
  const sent = [];
  const operation = resolved(contract("40", "PUT", "/v1/workspaces/{workspaceId}/policy"));
  const prepared = await preconditionRequest({ lifecycle: limits }, { load: async () => operation, providerForPlane: (plane) => plane }, operation, { method: "PUT", url: origin, headers: {} }, values, {}, async (request) => { sent.push(request); });
  assert.equal(prepared.precondition, undefined);
  assert.deepEqual(sent, []);
  assert.equal(Object.hasOwn(evidence({ operation, policy: {}, linked: {} }, { response: { status: 200, headers: {}, body: null } }), names.member), false);
});
