import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { Agent } from "undici";
import { digestHex, executorSettings } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { createOperationExecutor } from "./support/operation-executor.mjs";
import { createOperationTransport } from "../dist/src/execution/transport.js";
import { createDownloadWriter } from "../dist/src/storage/downloads.js";
import { requestAddress, requestMember } from "../dist/src/sources/addresses.js";
import { shapeViolations } from "../dist/src/sources/shape.js";

const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const admitted = "https://trd-abc123.z4.kusto.fabric.microsoft.com";
const key = "host:address";
const diagnostics = {
  code_paths: ["error.code"], message_paths: ["error.message"], code_headers: [], id_headers: [], detail_codes: [],
  analysis_services: { details_member: "details", code_member: "code", detail_member: "detail", value_member: "value", analysis_services_code: "none", error_path: ["error"], message_code: "none", markup: { source: "^$", flags: "gu" } },
};
const dispatcher = new Agent();
after(() => dispatcher.close());

function contract(change = () => {}) {
  const document = {
    document: "operation-contract", plane: "Kusto", spotultra_id: "1", operation: "Rows_Read", method: "POST", effect: "read", execution_identity: "either",
    host: "{address}", path: "/v1/rows",
    host_parameters: { members: [{ name: "address", type: "string", required: true, format: "uri" }] },
    body: { required: true, additional_properties_allowed: false, root: { type: "object" }, members: [{ name: "text", type: "string", required: true }] },
    response: { variants: [{
      status: 200, lifecycle: { kind: "terminal" }, root: { type: "string", format: "binary" },
      private_artifact_output: { maximum_bytes: 1048576, allowed_media_types: ["application/json"], logical_filename: "rows.json" },
    }] },
  };
  change(document);
  return document;
}

const literal = (document) => {
  document.host = "api.example.test";
  delete document.host_parameters;
};

const load = (change) => loadOperationContractJson(JSON.stringify(contract(change)), executorSettings.contract);

async function setup(t, { change, provider = "kusto" } = {}) {
  const document = contract(change);
  const text = JSON.stringify(document);
  const acquired = [];
  const calls = [];
  const root = await mkdtemp(join(tmpdir(), "host-parameters-"));
  const executor = createOperationExecutor({
    ...executorSettings,
    diagnostics,
    catalog: {
      resolve: async (_provider, id) => ({
        id: `${provider}/${id}`, provider, reference_id: id, plane: document.plane, effect: "read",
        contract_path: id, contract_sha256: digestHex(text), execution_identity: "either",
      }),
      readText: async (path) => path === "1" ? text : JSON.stringify({ plane: document.plane, spotultra_id: "1", members: [] }),
    },
    credentials: { acquire: async (resource) => { acquired.push(resource); return "token"; } },
    downloads: createDownloadWriter(root),
    fetch: async (url, init) => {
      calls.push({ url: String(url), headers: new Headers(init.headers), redirect: init.redirect });
      return Response.json({ rows: [[1, "x", null]] });
    },
  });
  t.after(async () => { await executor.close(); await rm(root, { recursive: true, force: true }); });
  const send = async (address) => JSON.parse((await executor.send({ plane: provider, id: "1", values: { ...(address === undefined ? {} : { [key]: address }), "body:text": "print" } }, context)).text);
  return { send, acquired, calls, executor };
}

test("a host template names exactly one required uri string, and a literal host takes no host input", () => {
  const loaded = load();
  assert.equal(loaded.host, "{address}");
  assert.deepEqual(loaded.hostParameters.members.map((member) => member.name), ["address"]);
  assert.equal(load(literal).hostParameters, null);
  for (const [label, change] of Object.entries({
    "literal with a host input": (document) => { document.host = "api.example.test"; },
    "template without a host input": (document) => { delete document.host_parameters; },
    "no members": (document) => { document.host_parameters.members = []; },
    "two members": (document) => { document.host_parameters.members.push({ name: "other", type: "string", required: true, format: "uri" }); },
    "template inside a host": (document) => { document.host = "{address}.example.test"; },
  })) assert.throws(() => load(change), { message: "Operation contract is invalid" }, label);
});

test("a host member that is valid elsewhere is refused unless it is the named required uri string without a credential", () => {
  for (const extra of [
    { name: "other" }, { required: false }, { type: "integer", format: "int32" }, { format: "uuid" },
    { sensitivity: { kind: "credential", when: "always" } }, { sensitivity: { kind: "credential", when: "uri_has_userinfo_or_query" } },
    { sensitivity: { kind: "credential", when: "always" }, credential_input: { mode: "opaque_binding", max_decoded_bytes: 16 } },
  ]) {
    const member = { name: "address", type: "string", required: true, format: "uri", ...extra };
    assert.ok(load((document) => { literal(document); document.query_parameters = { members: [member] }; }), JSON.stringify(extra));
    assert.throws(() => load((document) => { document.host_parameters.members = [member]; }), { message: "Operation contract is invalid" }, JSON.stringify(extra));
  }
});

test("a template host takes only terminal responses", () => {
  const followed = (document) => {
    delete document.effect;
    document.response.variants = [{ status: 202, lifecycle: { kind: "accepted_untrackable" } }];
  };
  assert.ok(load((document) => { followed(document); literal(document); }));
  assert.throws(() => load(followed), { message: "Operation contract is invalid" });
});

test("a template host takes no concurrency policy", () => {
  const guarded = (document) => {
    delete document.effect;
    document.concurrency = {
      kind: "etag",
      read: { plane: "Kusto", spotultra_id: "2", bindings: [{ from: "body:text", to: "query:text" }], etag: { source: "header", name: "ETag" } },
      apply: { location: "header", name: "If-Match" },
    };
  };
  assert.ok(load((document) => { guarded(document); literal(document); }));
  assert.throws(() => load(guarded), { message: "Operation contract is invalid" });
});

test("a host input is addressed like every other request input", () => {
  assert.equal(requestMember(key), "host_parameters:address");
  assert.deepEqual(requestAddress("host_parameters:address"), { section: "host_parameters", location: "host", path: "address" });
});

test("a corpus value source may state where a host input comes from", () => {
  const source = (member) => ({ member, required: true, kind: "runtime", source: { handled_by: "service-address", produced_by: "fabric/395", returns: "response:properties.address" }, basis: "ruling:test", reason: "Only the service assigns it." });
  assert.deepEqual(shapeViolations(source("host_parameters:address"), "member", 10), []);
  assert.notDeepEqual(shapeViolations(source("host:address"), "member", 10), []);
});

test("an admitted host is sent to with the token of the operation's own provider, and its file response still asks for JSON", async (t) => {
  const { send, acquired, calls, executor } = await setup(t);
  for (const address of [admitted, `${admitted}/`]) {
    const result = await send(address);
    assert.equal(result.http_status, 200, JSON.stringify(result));
    assert.deepEqual(JSON.parse(await readFile(result.download.path, "utf8")), { rows: [[1, "x", null]] });
  }
  assert.deepEqual(acquired, ["kusto", "kusto"]);
  for (const call of calls) {
    assert.equal(call.url, `${admitted}/v1/rows`);
    assert.equal(call.headers.get("accept"), "application/json");
    assert.equal(call.headers.get("authorization"), "Bearer token");
    assert.equal(call.redirect, "manual");
  }
  const form = JSON.parse((await executor.form({ plane: "kusto", id: "1" })).text);
  assert.deepEqual(form.slots.map((slot) => slot.key), [key, "body:text"], JSON.stringify(form));
});

const refusedHosts = {
  request_origin_invalid: [
    "http://trd-abc123.z4.kusto.fabric.microsoft.com", `${admitted}:8443`, `${admitted}:443`, `${admitted}/v1`, `${admitted}?a=1`, `${admitted}?`, `${admitted}#a`, `${admitted}#`,
    "https://user@trd-abc123.z4.kusto.fabric.microsoft.com", "https://user:secret@trd-abc123.z4.kusto.fabric.microsoft.com", "https://trd-abc123.z4.kusto.fabric.microsoft.com@evil.test",
    "https://trd-abc123.z4.kusto.fabric.microsoft.com\\@evil.test", "https://evil.test\\.kusto.fabric.microsoft.com", "https://evil.test/.kusto.fabric.microsoft.com", "https://evil.test#.kusto.fabric.microsoft.com",
    "https://exаmple.kusto.fabric.microsoft.com",
  ],
  operation_endpoint_refused: [
    "https://x.kusto.fabric.microsoft.com.evil.test", "https://x.kusto.fabric.microsoft.com.", "https://xkusto.fabric.microsoft.com", "https://kusto.fabric.microsoft.com", "https://a.b.c.kusto.fabric.microsoft.com",
    "https://x.kusto.fabric-microsoft.com", "https://x.kustoxfabric.microsoft.com", "https://x.kusto.fabric.microsoft.co", "https://-x.kusto.fabric.microsoft.com", "https://x_y.kusto.fabric.microsoft.com",
    "https://x.kusto.windows.net", "https://evil.test", "https://127.0.0.1", "https://[::1]",
    "https://api.fabric.microsoft.com", "https://api.powerbi.com", "https://graph.microsoft.com",
  ],
};

test("no token is acquired and nothing is sent for a host the operation's own provider does not admit", async (t) => {
  const { send, acquired, calls } = await setup(t);
  for (const [code, addresses] of Object.entries(refusedHosts)) {
    for (const address of addresses) {
      const result = await send(address);
      assert.ok([code, "compose_refused"].includes(result.code), `${address}: ${JSON.stringify(result)}`);
      assert.equal(result.requests_attempted, 0, address);
    }
  }
  for (const address of [undefined, null, 5, "", "trd-abc123.z4.kusto.fabric.microsoft.com"]) assert.equal((await send(address)).code, "compose_refused", String(address));
  assert.deepEqual(acquired, []);
  assert.deepEqual(calls, []);
});

test("a template host is refused for a provider without origin patterns, whatever address is given", async (t) => {
  const { send, acquired, calls } = await setup(t, { provider: "fabric", change: (document) => { document.plane = "Fabric"; } });
  for (const address of ["https://api.fabric.microsoft.com", admitted]) assert.equal((await send(address)).code, "operation_endpoint_refused");
  assert.deepEqual(acquired, []);
  assert.deepEqual(calls, []);
});

test("the transport itself acquires no token for a host outside every provider's origins and patterns", async () => {
  const acquired = [];
  const input = { providers: executorSettings.providers, credentials: { acquire: async (resource) => { acquired.push(resource); return "token"; } }, limits: {}, fetch: async () => Response.json({}) };
  const dispatch = createOperationTransport(input, context, "delegated", { attempted: 0, successful_write_response: false, downloads: [] }, false, () => dispatcher);
  const request = (origin) => ({ method: "GET", url: `${origin}/v1/rows`, headers: {} });
  for (const origin of refusedHosts.operation_endpoint_refused.slice(0, 14)) await assert.rejects(dispatch(request(origin)), { code: "operation_endpoint_refused" }, origin);
  assert.deepEqual(acquired, []);
  await dispatch(request(admitted));
  assert.deepEqual(acquired, ["kusto"]);
});
