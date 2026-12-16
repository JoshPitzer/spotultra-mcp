import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";

const user = { identifier: "synthetic", emailAddress: null, principalType: "User", capacityUserAccessRight: "Assign", profile: { id: "11111111-1111-4111-8111-111111111111", displayName: "Test profile" } };
const rows = [{ users: [] }, {}, { users: [user] }].map((fields, index) => ({
  id: `00000000-0000-4000-8000-00000000000${index}`,
  displayName: `Capacity ${index}`, state: "Active", capacityUserAccessRight: "Admin", admins: [], ...fields,
}));

test("Power BI capacity projections preserve empty, omitted and populated users without copying access data across planes", async (t) => {
  const fabricOnly = { id: "00000000-0000-4000-8000-000000000009", displayName: "Extra", region: "Test", sku: "F2", state: "Active" };
  const calls = [];
  const runtime = await corpusRuntime(t, (url, init) => {
    const path = new URL(url).pathname;
    calls.push(path);
    assert.equal(init.method, "GET");
    if (path === "/v1/capacities") return json({ value: [fabricOnly] });
    assert.ok(["/v1.0/myorg/capacities", "/v1.0/myorg/admin/capacities"].includes(path));
    return json({ value: rows });
  });
  for (const id of ["power-bi/75", "power-bi/9"]) {
    const direct = await operationHandlers.operation_call(runtime, { id, input: {} }, signal);
    assert.equal(direct.http_status, 200);
    assert.deepEqual(JSON.parse(JSON.stringify(direct.response.data.value)), rows, id);
    const run = await settledRun(runtime, { goal: { operations: [id] }, answers: {} }, signal);
    assert.equal(run.status, "completed");
    assert.deepEqual(run.result.records, id === "power-bi/75" ? [...rows, fabricOnly] : rows);
  }
  assert.deepEqual(calls, ["/v1.0/myorg/capacities", "/v1.0/myorg/capacities", "/v1/capacities", "/v1.0/myorg/admin/capacities", "/v1.0/myorg/admin/capacities"]);
});

test("a null nested profile leaves the capacity user intact and unrelated properties stay outside the projection", async (t) => {
  const { profile, ...principal } = user;
  const capacity = { ...rows[0], users: [{ ...principal, profile: null, unlisted: "not selected" }] };
  const runtime = await corpusRuntime(t, () => json({ value: [capacity] }));
  const direct = await operationHandlers.operation_call(runtime, { id: "power-bi/75", input: {} }, signal);
  assert.equal(direct.http_status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(direct.response.data.value)), [{ ...rows[0], users: [principal] }]);
});

test("admin capacity reads preserve a supplied Azure resource ID without inventing one for other rows", async (t) => {
  const resource = "/subscriptions/00000000-0000-4000-8000-000000000010/resourceGroups/example/providers/Microsoft.Fabric/capacities/example";
  const value = [{ ...rows[0], azureResourceId: resource }, rows[1]];
  const runtime = await corpusRuntime(t, (url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(new URL(url).pathname, "/v1.0/myorg/admin/capacities");
    return json({ value });
  });
  const id = "power-bi/9";
  const direct = await operationHandlers.operation_call(runtime, { id, input: {} }, signal);
  assert.equal(direct.http_status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(direct.response.data.value)), value);
  const selected = await operationHandlers.operation_call(runtime, { id, input: {}, select: ["id", "azureResourceId"] }, signal);
  assert.deepEqual(JSON.parse(JSON.stringify(selected.response.data.value)), [
    { id: value[0].id, azureResourceId: resource }, { id: value[1].id },
  ]);
  const run = await settledRun(runtime, { goal: { operations: [id] }, answers: {} }, signal);
  assert.equal(run.status, "completed");
  assert.deepEqual(run.result.records, value);
  assert.equal(run.result.in_kind, undefined);
});
