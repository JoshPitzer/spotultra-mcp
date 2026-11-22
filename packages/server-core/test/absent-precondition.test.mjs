import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mock } from "node:test";
import test from "node:test";

const json = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const errors = await json("../config/lifecycle/errors.json");
const codes = await json("../config/execution/codes.json");
const names = (await json("../config/execution/results.json")).precondition;
const absentKind = (await json("../config/contracts/grammar.json")).absent_lifecycle.kind;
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

const { preconditionRequest, operationLifecycle } = await import("../dist/src/execution/lifecycle.js");
const { evidence } = await import("../dist/src/execution/executor/result.js");
const { loadOperationContractJson } = await import("../dist/src/contracts/index.js");
const contractLimits = (await json("../config/execution/settings.json")).contract;

const input = { lifecycle: { max_continuation_token_bytes: 2048 }, limits: { json_max_depth: 32, result_max_bytes: 65536 } };
const roleCodes = ["RoleNotFound", "OneSecurityRoleNotFound"];
const missingRole = { errorCode: "EntityNotFound", moreDetails: [{ errorCode: "OneSecurityRoleNotFound", message: "The specified role was not found." }], message: "The requested resource could not be found" };
const missingItem = { errorCode: "EntityNotFound", message: "The requested resource could not be found", relatedResource: { resourceId: "i1", resourceType: "Item" } };
const missingRoleTopLevel = { errorCode: "RoleNotFound", message: "The specified role was not found." };
const missingRoleOData = { error: { code: "NotFound", message: "Not found", details: [{ code: "RoleNotFound", message: "The specified role was not found." }] } };
const neither = { errorCode: "ItemNotFound", message: "The requested item could not be found" };

const shapes = [
  {
    label: "member read bound from a body member",
    read: { id: "50", path: "/v1/workspaces/{workspaceId}/items/{itemId}/roles/{roleName}", bindings: [{ from: "path:workspaceId", to: "path:workspaceId" }, { from: "path:itemId", to: "path:itemId" }, { from: "body:name", to: "path:roleName" }] },
    write: { id: "51", method: "POST", path: "/v1/workspaces/{workspaceId}/items/{itemId}/roles" },
    values: { "path:workspaceId": "w1", "path:itemId": "i1", "body:name": "readers" },
    url: `${origin}/v1/workspaces/w1/items/i1/roles/readers`,
  },
  {
    label: "collection read",
    read: { id: "60", path: "/v1/workspaces/{workspaceId}/items/{itemId}/roles", bindings: [{ from: "path:workspaceId", to: "path:workspaceId" }, { from: "path:itemId", to: "path:itemId" }] },
    write: { id: "61", method: "PUT", path: "/v1/workspaces/{workspaceId}/items/{itemId}/roles" },
    values: { "path:workspaceId": "w1", "path:itemId": "i1" },
    url: `${origin}/v1/workspaces/w1/items/i1/roles`,
  },
];

function contract(id, method, path, concurrency = null, absent = undefined) {
  return { plane: "Fabric", spotultraId: id, method, path, concurrency, responseVariants: [{ status: 200, lifecycle: { kind: "terminal" } }], ...(absent ? { absentResponses: absent } : {}) };
}

function resolved(value) {
  return { contract: value, enums: new Map(), entry: { provider: "fabric", reference_id: value.spotultraId, contract_sha256: `sha-${value.spotultraId}` } };
}

function setup(shape, answer, errorCodes = roleCodes) {
  const policy = { kind: "etag", read: { plane: "Fabric", spotultraId: shape.read.id, bindings: shape.read.bindings, etag: { source: "header", name: "ETag" } }, apply: { location: "header", name: "If-Match" } };
  const operations = new Map([
    [shape.read.id, resolved(contract(shape.read.id, "GET", shape.read.path, null, [{ status: 404, errorCodes }]))],
    [shape.write.id, resolved(contract(shape.write.id, shape.write.method, shape.write.path, policy))],
  ]);
  const resolver = { load: async (_provider, id) => operations.get(id), providerForPlane: (plane) => plane.toLowerCase() };
  const sent = [];
  const dispatch = async (request) => { sent.push(request); return answer; };
  const operation = operations.get(shape.write.id);
  const request = { method: shape.write.method, url: origin + shape.write.path, headers: {}, body: "{\"name\":\"readers\"}" };
  const prepare = () => preconditionRequest(input, resolver, operation, request, shape.values, {}, dispatch);
  return { operation, operations, resolver, sent, prepare, request };
}

const notFound = (body, headers = {}) => ({ status: 404, headers, body });

for (const shape of shapes) {
  test(`${shape.label}: a 404 carrying a listed code in moreDetails sends the write without If-Match and says no precondition was applied`, async () => {
    const { operation, sent, prepare, request } = setup(shape, notFound(missingRole));
    const prepared = await prepare();
    assert.deepEqual(sent.map((sentRequest) => [sentRequest.method, sentRequest.url]), [["GET", shape.url]]);
    assert.equal(prepared.request, request);
    assert.equal(Object.keys(prepared.request.headers).some((name) => name.toLowerCase() === "if-match"), false);
    const reply = evidence({ operation, policy: {}, linked: {}, precondition: prepared.precondition }, { response: { status: 201, headers: {}, body: null }, complete: true, outcome: "completed" });
    assert.deepEqual(reply[names.member], { [names.applied]: false, [names.http_status]: 404, [names.error_code]: "OneSecurityRoleNotFound", [names.plane]: "fabric", [names.id]: shape.read.id });
  });

  test(`${shape.label}: a 404 carrying a listed code at the top level matches`, async () => {
    const { prepare } = setup(shape, notFound(missingRoleTopLevel));
    assert.equal((await prepare()).precondition.error_code, "RoleNotFound");
  });

  test(`${shape.label}: a 404 carrying a listed code in error.details matches`, async () => {
    const { prepare } = setup(shape, notFound(missingRoleOData));
    assert.equal((await prepare()).precondition.applied, false);
  });

  test(`${shape.label}: a 404 for a missing item refuses with precondition_read_refused`, async () => {
    const { prepare } = setup(shape, notFound(missingItem));
    await assert.rejects(prepare(), { code: errors.precondition_read_refused });
  });

  test(`${shape.label}: a 404 carrying neither code refuses`, async () => {
    const { prepare } = setup(shape, notFound(neither));
    await assert.rejects(prepare(), { code: errors.precondition_read_refused });
  });

  test(`${shape.label}: a 404 with no body refuses`, async () => {
    const { prepare } = setup(shape, notFound(null));
    await assert.rejects(prepare(), { code: errors.precondition_read_refused });
  });

  test(`${shape.label}: another status carrying a listed code refuses`, async () => {
    const { prepare } = setup(shape, { status: 400, headers: {}, body: missingRole });
    await assert.rejects(prepare(), { code: errors.precondition_read_refused });
  });

  test(`${shape.label}: a 200 answer still applies the etag`, async () => {
    const { prepare } = setup(shape, { status: 200, headers: { etag: "\"e1\"" }, body: null });
    const prepared = await prepare();
    assert.equal(prepared.request.headers["If-Match"], "\"e1\"");
    assert.equal(prepared.precondition.applied, true);
  });
}

test("a code shared by several kinds of absence matches each of them; choosing a code that names the resource is the contract author's responsibility", async () => {
  for (const body of [missingRole, missingItem]) {
    const { prepare } = setup(shapes[0], notFound(body), ["EntityNotFound"]);
    assert.equal((await prepare()).precondition.error_code, "EntityNotFound");
  }
});

test("a plain call of the read answered with the absent variant is still an api error", async () => {
  const { operations, resolver } = setup(shapes[0], notFound(missingRole));
  const read = operations.get(shapes[0].read.id);
  await assert.rejects(operationLifecycle(input, resolver, read, { method: "GET", url: shapes[0].url, headers: {} }, notFound(missingRole), {}, async () => { throw new Error("no follow-up"); }), (error) => error.code === codes.api_error_response && error.details.error_code === "EntityNotFound");
});

const document = (variants, method = "GET") => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: "900", operation: "Roles_Get", method, path: "/v1/workspaces/{workspaceId}/roles/{roleName}", host: "api.fabric.microsoft.com", execution_identity: "either",
  path_parameters: { members: [{ name: "workspaceId", type: "string", required: true }, { name: "roleName", type: "string", required: true }] },
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" } }, ...variants] },
});
const load = (value) => loadOperationContractJson(JSON.stringify(value), contractLimits);
const absent = (extra = {}, lifecycle = {}) => ({ status: 404, lifecycle: { kind: absentKind, error_codes: ["RoleNotFound"], ...lifecycle }, ...extra });

test("the loader keeps an absent variant apart from the response variants", () => {
  const loaded = load(document([absent()]));
  assert.deepEqual(loaded.responseVariants.map((variant) => variant.status), [200]);
  assert.deepEqual(loaded.absentResponses, [{ status: 404, errorCodes: ["RoleNotFound"] }]);
  assert.equal(Object.hasOwn(load(document([])), "absentResponses"), false);
});

test("the loader refuses absent variants outside the grammar", () => {
  assert.doesNotThrow(() => load(document([absent()])));
  const refused = [
    ["a success status", absent({ status: 200 })],
    ["another error status", absent({ status: 410 })],
    ["no error codes", { status: 404, lifecycle: { kind: absentKind } }],
    ["an empty code list", absent({}, { error_codes: [] })],
    ["a blank code", absent({}, { error_codes: [" "] })],
    ["a repeated code", absent({}, { error_codes: ["RoleNotFound", "RoleNotFound"] })],
    ["members", absent({ root: { type: "object" }, members: [{ name: "name", type: "string" }] })],
    ["pagination", absent({ pagination: { collection_path: "value" } })],
    ["headers", absent({ headers: [{ name: "etag", type: "string" }] })],
    ["an unknown lifecycle key", absent({}, { result_status: 200 })],
    ["an unknown variant key", absent({ reason: "missing" })],
  ];
  for (const [label, variant] of refused) assert.throws(() => load(document([variant])), undefined, label);
  assert.throws(() => load(document([absent(), absent()])), undefined, "a repeated status");
  assert.throws(() => load(document([absent()], "DELETE")), undefined, "a write");
  assert.throws(() => load({ ...document([]), response: { variants: [absent()] } }), undefined, "only an absent variant");
  assert.throws(() => load(document([{ status: 404, lifecycle: { kind: "terminal" } }])), undefined, "a terminal error status");
});
