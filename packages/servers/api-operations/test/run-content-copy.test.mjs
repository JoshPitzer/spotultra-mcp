import assert from "node:assert/strict";
import test from "node:test";
import { completed, listHandlers } from "./fixtures/chains.mjs";
import { setup, goal, writes } from "./support/run-scenarios.mjs";

const definitions = {
  "it-1": { parts: [{ path: "definition.pbir", payload: "c2FsZXMtcGJpcg==", payloadType: "InlineBase64" }, { path: "report.json", payload: "c2FsZXMtcmVwb3J0", payloadType: "InlineBase64" }] },
  "it-2": { format: "PBIR", parts: [{ path: "report.json", payload: "Y29zdHM=", payloadType: "InlineBase64" }] },
  "it-4": { format: "PBIR", parts: [{ path: "report.json", payload: "bWFyZ2lucw==", payloadType: "InlineBase64" }] },
};

const copyHandlers = (overrides = {}) => listHandlers({ "fabric/365": (values) => completed({ definition: definitions[values["path:itemId"]] }), "fabric/344": () => completed({ id: "it-new" }), ...overrides });

const copyTarget = {
  "g2/path_parameters:workspaceId": { match: { displayName: "XYZ" } },
  "g2/body:type": { value: "Report" },
};

const copyOne = {
  "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } },
  "g1/path_parameters:itemId": { match: { displayName: "Sales" } },
  ...copyTarget,
  "g2/body:displayName": { value: "Sales copy" },
};

const copyGoal = goal(["fabric/365", "fabric/344"]);

test("a run reads the definition without asking, stops once for confirmation and creates the item with the parts unchanged", async () => {
  const { invoker, start, call } = setup(copyHandlers());
  const pending = await start(copyGoal, copyOne);
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(writes(invoker, "fabric/365").map((entry) => entry.values), [{ "path:workspaceId": "ws-abc", "path:itemId": "it-1" }]);
  assert.equal(writes(invoker, "fabric/344").length, 0);
  assert.deepEqual(pending.confirmation.writes.map((entry) => entry.step), ["g2"]);
  assert.deepEqual(pending.confirmation.writes[0].shown[0].body, { "path:workspaceId": "ws-xyz", "body:displayName": "Sales copy", "body:type": "Report", "body:definition.parts": definitions["it-1"].parts });
  assert.ok(pending.stated.some((entry) => entry.ref === "g1/path_parameters:itemId"));
  assert.ok(pending.stated.some((entry) => entry.ref === "g2/path_parameters:workspaceId"));
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/344").map((entry) => entry.values["body:definition.parts"]), [definitions["it-1"].parts]);
  assert.equal(Object.hasOwn(writes(invoker, "fabric/344")[0].values, "body:definition.format"), false);
  assert.equal(writes(invoker, "fabric/365").length, 1);
});

test("a read that returns no content stops the run before anything is written", async () => {
  const { invoker, start } = setup(copyHandlers({ "fabric/365": () => completed({}) }));
  const stopped = await start(copyGoal, copyOne);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "handed_value_missing");
  assert.match(stopped.stop.detail, /g2\/body:definition/u);
  assert.equal(writes(invoker, "fabric/344").length, 0);
});

test("every record of a set is copied with its own content after one confirmation", async () => {
  const { invoker, start, call } = setup(copyHandlers());
  const pending = await start(goal(["fabric/365", "fabric/344"]), {
    "g1/path_parameters:workspaceId": copyOne["g1/path_parameters:workspaceId"],
    "g1/path_parameters:itemId": { set: { where: { type: "report" } } },
    ...copyTarget,
    "g2/body:type": { value: "report" },
    "g2/body:displayName": { from_record: { set: "g1/path_parameters:itemId", member: "displayName" } },
  });
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.set.count, 3);
  assert.equal(writes(invoker, "fabric/365").length, 3);
  assert.equal(writes(invoker, "fabric/344").length, 0);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/344").map((entry) => [entry.values["body:displayName"], entry.values["body:definition.format"], entry.values["body:definition.parts"]]), [
    ["Sales", undefined, definitions["it-1"].parts], ["Costs", "PBIR", definitions["it-2"].parts], ["Margins", "PBIR", definitions["it-4"].parts],
  ]);
});
