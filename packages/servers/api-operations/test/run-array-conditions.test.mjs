import assert from "node:assert/strict";
import test from "node:test";
import { completed, listHandlers } from "./fixtures/chains.mjs";
import { setup, goal, writes } from "./support/run-scenarios.mjs";

const abc = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };

const connected = [
  { id: "c-1", displayName: "Exact", type: "Report", connectionDetails: { type: "SQL" }, configuredBy: "kelly@example.com" },
  { id: "c-2", displayName: "Spaced", type: "Report", connectionDetails: { type: " sql " }, configuredBy: "KELLY@EXAMPLE.COM" },
  { id: "c-3", displayName: "Longer", type: "Report", connectionDetails: { type: "SQL Server" }, configuredBy: "ann@example.com" },
  { id: "c-4", displayName: "NullParent", type: "Report", connectionDetails: null },
  { id: "c-5", displayName: "Absent", type: "Report" },
  { id: "c-6", displayName: "Array", type: "Report", connectionDetails: [{ type: "SQL" }] },
  { id: "c-7", displayName: "NullValue", type: "Report", connectionDetails: { type: null }, configuredBy: null },
];

function byCondition(where) {
  return { ...abc, "g1/body:items": { set: { where } } };
}

const tagged = [
  { id: "t-1", displayName: "Budget", type: "Report", tags: [{ id: "tag-fin", displayName: "Finance" }, { id: "tag-oth", displayName: "Other" }], users: [{ identifier: "ann@example.com", accessRight: "Viewer" }, { identifier: "bob@example.com", accessRight: "Owner" }] },
  { id: "t-2", displayName: "Roster", type: "Report", tags: [{ id: "tag-oth", displayName: "Other" }], users: [{ identifier: "ann@example.com", accessRight: "Owner" }] },
  { id: "t-3", displayName: "Empty", type: "Report", tags: [], users: [] },
  { id: "t-4", displayName: "Absent", type: "Report" },
  { id: "t-5", displayName: "Upper", type: "Report", tags: [{ id: "tag-fin-2", displayName: " FINANCE " }] },
  { id: "t-6", displayName: "Partial", type: "Report", tags: [{ id: "tag-team", displayName: "Finance team" }] },
  { id: "t-7", displayName: "Nulls", type: "Report", tags: null },
  { id: "t-8", displayName: "NotArray", type: "Report", tags: { id: "tag-fin", displayName: "Finance" } },
];

test("a nested value condition selects whole values ignoring case and outer spaces, and skips absent, null and array members", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/2": () => completed({ value: connected }) }));
  const pending = await start(goal(["fabric/3"]), byCondition({ "connectionDetails.type": "sql" }));
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.targets, [{ name: "Exact", id: "c-1", show: { "connectionDetails.type": "SQL", type: "Report" } }, { name: "Spaced", id: "c-2", show: { "connectionDetails.type": " sql ", type: "Report" } }]);
  assert.deepEqual(pending.confirmation.set.conditions_read_as, ['connectionDetails.type equals "sql" as a whole text, ignoring case and outer spaces; a part of a text does not match. A record without it is not selected.']);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("a top-level value condition on a field that is not a name selects by whole value ignoring case", async () => {
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: connected }) }));
  const pending = await start(goal(["fabric/3"]), byCondition({ configuredBy: "Kelly@Example.com" }));
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.name), ["Exact", "Spaced"]);
});

test("a value condition that matches no record stops with an empty set and sends nothing", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/2": () => completed({ value: connected }) }));
  const stopped = await start(goal(["fabric/3"]), byCondition({ "connectionDetails.type": "Oracle" }));
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "empty_set");
  const selection = stopped.steps.find((step) => step.step === "g1/body:items");
  assert.equal(selection.records_read, connected.length);
  assert.equal(selection.list_complete, true);
  assert.equal(selection.selected, 0);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("a set condition on a member inside an array selects every record where any element matches, ignoring case, and no record with an empty or absent array", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/2": () => completed({ value: tagged }) }));
  const pending = await start(goal(["fabric/3"]), byCondition({ "tags[].displayName": "finance" }));
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.set.targets.map((target) => [target.name, target.id]), [["Budget", "t-1"], ["Upper", "t-5"]]);
  assert.match(pending.confirmation.set.conditions_read_as[0], /^at least one element of tags\[\]\.displayName equals "finance" as a whole text/u);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("a value no element holds, or only part of an element's value, gives an empty set that names the values seen inside the array and sends nothing", async () => {
  const { invoker, start } = setup(listHandlers({ "fabric/2": () => completed({ value: tagged }) }));
  const stopped = await start(goal(["fabric/3"]), byCondition({ "tags[].displayName": "Fin" }));
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "empty_set");
  assert.match(stopped.stop.detail, /Finance team/u);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("a fixed-value condition inside an array matches any element exactly", async () => {
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: tagged }) }));
  const pending = await start(goal(["fabric/3"]), byCondition({ "users[].accessRight": "Owner" }));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["t-1", "t-2"]);
});

test("a condition through two array levels matches when any inner element of any outer element matches", async () => {
  const subscribed = [
    { id: "s-1", displayName: "Two", subscriptions: [{ title: "A", users: [{ identifier: "bob@example.com" }] }, { title: "B", users: [{ identifier: "Ann@Example.com" }] }] },
    { id: "s-2", displayName: "NoUsers", subscriptions: [{ title: "C", users: [] }] },
    { id: "s-3", displayName: "AbsentUsers", subscriptions: [{ title: "D" }] },
    { id: "s-4", displayName: "Other", subscriptions: [{ title: "E", users: [{ identifier: "carl@example.com" }] }] },
  ];
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: subscribed }) }));
  const pending = await start(goal(["fabric/3"]), byCondition({ "subscriptions[].users[].identifier": "ann@example.com" }));
  assert.deepEqual(pending.confirmation.set.targets, [{ name: "Two", id: "s-1" }]);
});

test("an identity condition inside an array resolves the name through its list, and a misspelt name asks before anything is written", async () => {
  const tags = [{ id: "tag-fin", displayName: "Finance" }, { id: "tag-oth", displayName: "Other" }];
  const { invoker, start } = setup(listHandlers({ "fabric/2": () => completed({ value: tagged }), "fabric/94": () => completed({ value: tags }) }));
  const pending = await start(goal(["fabric/3"]), byCondition({ "tags[].id": { match: { displayName: "Finance" } } }));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["t-1"]);
  const asked = await start(goal(["fabric/3"]), byCondition({ "tags[].id": { match: { displayName: "Finanse" } } }));
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked));
  assert.equal(asked.questions[0].ref, "g1/body:items/where:tags[].id");
  assert.match(JSON.stringify(asked.questions[0]), /Finance/u);
  assert.equal(writes(invoker, "fabric/3").length, 0);
});

test("an identity condition inside an array that is resolved for each record keeps a record when any element names the resolved record", async () => {
  const { invoker, start } = setup({
    "fabric/47": () => completed({ value: [
      { id: "a-1", displayName: "One", workspaceId: "ws-abc", shortcuts: [{ folderId: "f-2" }, { folderId: "f-1" }] },
      { id: "a-2", displayName: "Two", workspaceId: "ws-abc", shortcuts: [{ folderId: "f-2" }] },
      { id: "a-3", displayName: "Three", workspaceId: "ws-abc" },
    ] }),
    "fabric/4": () => completed({ value: [{ id: "f-1", displayName: "Q1" }, { id: "f-2", displayName: "Archive" }] }),
    "fabric/49": () => completed(null),
  });
  const result = await start(goal(["fabric/49"]), { "g1/body:items": { set: { where: { "shortcuts[].folderId": { match: { displayName: "Q1" } } } } } });
  assert.equal(result.status, "needs_confirmation", JSON.stringify(result));
  assert.deepEqual(result.confirmation.set.targets.map((target) => target.id), ["a-1"]);
  assert.equal(writes(invoker, "fabric/49").length, 0);
});

test("a per-record identity condition does not keep a record without the member when the resolved record has no identity", async () => {
  const { start } = setup({
    "fabric/47": () => completed({ value: [{ id: "a-1", displayName: "One", workspaceId: "ws-abc" }, { id: "a-2", displayName: "Two", workspaceId: "ws-abc", homeFolderId: "f-1" }] }),
    "fabric/4": () => completed({ value: [{ displayName: "Q1" }] }),
    "fabric/49": () => completed(null),
  });
  const result = await start(goal(["fabric/49"]), { "g1/body:items": { set: { where: { homeFolderId: { match: { displayName: "Q1" } } } } } });
  assert.equal(result.status, "stopped", JSON.stringify(result));
  assert.equal(result.stop.reason, "empty_set");
});

test("a per-record identity condition is resolved in the scope each record names, and no list is read for a record without the member", async () => {
  const folders = { "ws-abc": [{ id: "f-1", displayName: "Q1" }], "ws-xyz": [{ id: "x-1", displayName: "Q1" }, { id: "x-2", displayName: "Archive" }] };
  const { invoker, start } = setup({
    "fabric/47": () => completed({ value: [
      { id: "a-1", displayName: "One", workspaceId: "ws-abc", homeFolderId: "f-1" },
      { id: "a-2", displayName: "Two", workspaceId: "ws-xyz", homeFolderId: "x-1" },
      { id: "a-3", displayName: "Three", workspaceId: "ws-xyz", homeFolderId: "x-2" },
      { id: "a-4", displayName: "Four" },
    ] }),
    "fabric/4": (values) => completed({ value: folders[values["path:workspaceId"]] }),
    "fabric/49": () => completed(null),
  });
  const result = await start(goal(["fabric/49"]), { "g1/body:items": { set: { where: { homeFolderId: { match: { displayName: "Q1" } } } } } });
  assert.equal(result.status, "needs_confirmation", JSON.stringify(result));
  assert.deepEqual(result.confirmation.set.targets.map((target) => target.id), ["a-1", "a-2"]);
  assert.deepEqual(writes(invoker, "fabric/4").map((entry) => entry.values["path:workspaceId"]), ["ws-abc", "ws-xyz"]);
});

test("several conditions inside one array must be met by one element: ann as Owner does not select a record where ann is Viewer and someone else is Owner", async () => {
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: tagged }) }));
  const pending = await start(goal(["fabric/3"]), byCondition({ "users[].identifier": "ann@example.com", "users[].accessRight": "Owner" }));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["t-2"]);
});

test("conditions through nested arrays share the outer element, and conditions on the same inner array share the inner element", async () => {
  const records = [
    { id: "n-1", displayName: "Split", subscriptions: [{ title: "Weekly", users: [{ identifier: "bob@example.com", role: "Owner" }] }, { title: "Daily", users: [{ identifier: "ann@example.com", role: "Owner" }] }] },
    { id: "n-2", displayName: "Same", subscriptions: [{ title: "Daily" }, { title: "Weekly", users: [{ identifier: "bob@example.com", role: "Owner" }, { identifier: "ann@example.com", role: "Owner" }] }] },
    { id: "n-3", displayName: "Crossed", subscriptions: [{ title: "Weekly", users: [{ identifier: "ann@example.com", role: "Viewer" }, { identifier: "bob@example.com", role: "Owner" }] }] },
  ];
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: records }) }));
  const pending = await start(goal(["fabric/3"]), byCondition({ "subscriptions[].title": "Weekly", "subscriptions[].users[].identifier": "ann@example.com", "subscriptions[].users[].role": "Owner" }));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["n-2"]);
});

test("a condition on an array of single values matches any element, and conditions on different arrays combine independently", async () => {
  const records = [
    { id: "a-1", displayName: "Both", admins: ["Bob@Example.com", "carl@example.com"], tags: [{ id: "tag-fin", displayName: "Finance" }] },
    { id: "a-2", displayName: "AdminOnly", admins: ["bob@example.com"], tags: [] },
    { id: "a-3", displayName: "Empty", admins: [], tags: [{ id: "tag-fin", displayName: "Finance" }] },
    { id: "a-4", displayName: "NotArray", admins: "bob@example.com", tags: [{ id: "tag-fin", displayName: "Finance" }] },
  ];
  const { start } = setup(listHandlers({ "fabric/2": () => completed({ value: records }) }));
  const pending = await start(goal(["fabric/3"]), byCondition({ "admins[]": "bob@example.com", "tags[].displayName": "Finance" }));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.id), ["a-1"]);
});
