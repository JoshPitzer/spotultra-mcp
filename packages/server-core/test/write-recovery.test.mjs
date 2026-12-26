import { diagnostics } from "./support/diagnostics.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { digestHex, executorSettings } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { createOperationExecutor } from "./support/operation-executor.mjs";
import { createDownloadWriter } from "../dist/src/storage/downloads.js";

const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const job = "00000000-0000-4000-8000-000000000008";
const scope = "00000000-0000-4000-8000-000000000009";
const request = { plane: "fabric", id: "1", values: { "path:parent": scope } };

function fixture() {
  const common = { document: "operation-contract", plane: "Fabric", host: "api.fabric.microsoft.com", execution_identity: "either" };
  const uuid = name => ({ name, type: "string", format: "uuid", required: true });
  const read = {
    plane: "Fabric", spotultra_id: "2", recover_uncertain_write: true,
    target: { kind: "response_location", header: "Location", origin: "contracted" },
    bindings: [{ from: "path:parent", to: "path:parent" }, { from: "response_header:x-job-handle", to: "path:task" }],
    completion: { path: "response:phase", pending_values: ["Busy"], succeeded_values: ["Done"], failed_values: ["Error"] },
  };
  const start = {
    ...common, spotultra_id: "1", operation: "Start", method: "POST", path: "/parents/{parent}/start",
    path_parameters: { members: [uuid("parent")] },
    response: { variants: [{ status: 202, lifecycle: { kind: "accepted_with_reconciliation_read", read },
      headers: { members: ["location", "x-job-handle"].map(name => ({ name, type: "string", always_present: false })) } }] },
  };
  const status = {
    ...common, spotultra_id: "2", operation: "Status", method: "GET", path: "/parents/{parent}/tasks/{task}",
    path_parameters: { members: [uuid("parent"), uuid("task")] },
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" },
      members: [{ name: "phase", type: "string", always_present: true }] }] },
  };
  return { start, status, read };
}

async function setup(t, change = () => {}) {
  const data = fixture();
  change(data);
  const files = { "1": JSON.stringify(data.start), "2": JSON.stringify(data.status) };
  const calls = [];
  const root = await mkdtemp(join(tmpdir(), "recovery-test-"));
  const executor = createOperationExecutor({
    ...executorSettings,
    diagnostics,
    catalog: {
      resolve: async (provider, id) => ({
        id: provider + "/" + id, provider, reference_id: id, plane: "Fabric", effect: id === "1" ? "write" : "read",
        contract_path: id, contract_sha256: digestHex(files[id]), execution_identity: "either",
      }),
      readText: async file => files[file],
    },
    credentials: { acquire: async () => "token" },
    downloads: createDownloadWriter(root),
    fetch: async (url, init) => {
      calls.push([init.method, String(url)]);
      if (init.method === "POST") return Response.json({}, { status: 503, headers: { "X-Job-Handle": job, "x-ms-request-id": scope } });
      return Response.json({ phase: "Done" });
    },
  });
  t.after(async () => { await executor.close(); await rm(root, { recursive: true, force: true }); });
  return { executor, calls };
}

test("recovery gets the header, scope, read URL and completion member from the contract", async t => {
  const { executor, calls } = await setup(t);
  const result = JSON.parse((await executor.send(request, context)).text);
  assert.equal(result.earlier_write_verified, true, JSON.stringify(result));
  assert.equal(result.outcome, "completed");
  assert.deepEqual(calls, [
    ["POST", "https://api.fabric.microsoft.com/parents/" + scope + "/start"],
    ["GET", "https://api.fabric.microsoft.com/parents/" + scope + "/tasks/" + job],
  ]);
});

test("an ordinary tracking binding alone never opts a write into recovery", async t => {
  const { executor, calls } = await setup(t, ({ read }) => { delete read.recover_uncertain_write; });
  const first = JSON.parse((await executor.send(request, context)).text);
  assert.ok(first.retry_confirmation);
  assert.equal((await executor.send(request, context)).code, "write_outcome_uncertain");
  assert.deepEqual(calls.map(([method]) => method), ["POST"]);
});

test("unsafe recovery declarations are refused by the contract loader", () => {
  for (const change of [
    ({ read }) => { read.recover_uncertain_write = "true"; },
    ({ start }) => { start.method = "GET"; },
    ({ start }) => { start.response.variants[0].status = 201; },
    ({ start }) => { start.response.variants[0].headers.members.pop(); },
    ({ read }) => { delete read.target.origin; },
    ({ read }) => { read.bindings.shift(); },
    ({ read }) => { read.bindings[1].from = "response:task"; },
    ({ read }) => { read.plane = "PowerBI"; },
  ]) {
    const data = fixture();
    change(data);
    assert.throws(() => loadOperationContractJson(JSON.stringify(data.start), executorSettings.contract), { message: "Operation contract is invalid" });
  }
});

test("invalid recovery targets fail before any write", async t => {
  for (const change of [
    ({ status }) => { status.method = "POST"; },
    ({ status }) => { delete status.path_parameters.members[1].format; },
    ({ read }) => { read.bindings[1].to = "path:wrong"; },
    ({ read }) => { read.completion.path = "response:missing"; },
  ]) {
    const { executor, calls } = await setup(t, change);
    const reply = await executor.send(request, context);
    assert.equal(reply.code, "linked_read_invalid", reply.text);
    assert.deepEqual(calls, []);
  }
});
