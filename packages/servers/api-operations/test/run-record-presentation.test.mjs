import assert from "node:assert/strict";
import test from "node:test";
import { recordName, recordNaming } from "../dist/src/runs/match.js";
import { readFile } from "node:fs/promises";
import { completed, connectionHandlers, connections as connectionRecords, items, listHandlers, namedConnections, refreshHandlers } from "./fixtures/chains.mjs";
import { setup, goal, writes } from "./support/run-scenarios.mjs";

const runLimits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));

const abc = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };

const connectionRef = "g1/path_parameters:connectionId";

const namedHandlers = (records = namedConnections) => connectionHandlers({ "fabric/70": () => completed({ value: records }) });

const byType = (type) => ({ [connectionRef]: { match: { "connectionDetails.type": type } } });

function byCondition(where) {
  return { ...abc, "g1/body:items": { set: { where } } };
}

const used = (id, displayName, lastCredentialUsedDateTime, extra = {}) => ({ id, displayName, connectionRecency: { lastCredentialUsedDateTime }, ...extra });

const dated = [
  used("d-1", "Old", "2025-06-30T10:00:00Z", { usageCount: 1 }),
  used("d-2", "Eve", "2025-12-31T23:59:59.999Z", { usageCount: "12" }),
  used("d-3", "Day", "2026-01-01T00:00:00Z", { usageCount: 3 }),
  used("d-4", "Late", "2026-01-01T23:59:59Z", { usageCount: 4.5 }),
  used("d-5", "Next", "2026-01-02T00:00:00Z", { usageCount: null }),
  used("d-6", "Never", null, { usageCount: 0 }),
  { id: "d-7", displayName: "Bare" },
  used("d-8", "Odd", "last winter", { usageCount: "many" }),
  used("d-9", "Local", "2025-12-31T23:30:00", { usageCount: -2 }),
  used("d-10", "Offset", "2026-01-01T01:00:00+02:00", { usageCount: 7, bindings: [{ boundDateTime: "2024-05-01T00:00:00Z" }, { boundDateTime: "2026-03-01T00:00:00Z" }] }),
];

async function chosen(where) {
  const { invoker, start } = setup(connectionHandlers({ "fabric/70": () => completed({ value: dated }) }));
  const pending = await start(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { set: { where } } });
  return { pending, invoker, names: pending.confirmation?.set.targets.map((target) => target.name) };
}

const lastUsed = "connectionRecency.lastCredentialUsedDateTime";

const failedRefresh = {
  "g1/path_parameters:groupId": { match: { name: "ABC" } },
  "g1/path_parameters:datasetId": { set: { where: { "power-bi/183": { where: { status: "Failed" } } } } },
};

const refreshGoal = goal(["power-bi/184"]);

const typed = [
  { id: "y-1", displayName: "Reports share", connectionDetails: { type: "File" } },
  { id: "y-2", displayName: "Landing", connectionDetails: { type: " folder " } },
  { id: "y-3", displayName: "Lake", connectionDetails: { type: "AzureDataLakeStorage" } },
  { id: "y-4", displayName: "Warehouse", connectionDetails: { type: "SQL" } },
  { id: "y-5", displayName: "Untyped" },
  { id: "y-6", displayName: "Null type", connectionDetails: { type: null } },
];

async function connectionsBy(where) {
  const { invoker, start, call } = setup(connectionHandlers({ "fabric/70": () => completed({ value: typed }) }));
  const view = await start(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { set: { where } } });
  return { view, invoker, call, names: view.confirmation?.set.targets.map((target) => target.name) };
}

async function itemsBy(where, records = items) {
  const { invoker, start, call } = setup(listHandlers({ "fabric/2": (values) => completed({ value: records.filter((item) => values["query:type"] === undefined || item.type === values["query:type"]) }), "fabric/3": () => completed(null), "fabric/94": () => completed({ value: [{ id: "tag-fin", displayName: "Finance" }, { id: "tag-oth", displayName: "Other" }] }) }));
  const view = await start(goal(["fabric/3"]), byCondition(where));
  return { view, invoker, call, names: view.confirmation?.set.targets.map((target) => target.name) };
}

const named = [
  { id: "w-1", displayName: "Test alpha" },
  { id: "w-2", displayName: "beta TEST" },
  { id: "w-3", displayName: " Contest entries " },
  { id: "w-4", displayName: "Production" },
  { id: "w-5", displayName: null },
  { id: "w-6" },
  { id: "w-7", displayName: "Café test" },
  { id: "w-8", displayName: 5 },
  { id: "w-9", displayName: ["Test"] },
];

async function workspacesBy(where) {
  const { invoker, start, call } = setup(listHandlers({ "fabric/1": () => completed({ value: named }), "fabric/22": () => completed(null) }));
  const view = await start(goal(["fabric/22"]), { "g1/path_parameters:workspaceId": { set: { where } } });
  return { view, invoker, call, ids: view.confirmation?.set.targets.map((target) => target.id) };
}

const deleteAll = {
  "g1/path_parameters:groupId": { match: { name: "ABC" } },
  "g1/path_parameters:reportId": { set: "all" },
};

const deleteGoal = goal(["power-bi/12"]);

const manyReports = Array.from({ length: 10 }, (_, index) => ({ id: `m-${index}`, name: `Report ${index}` }));

const ownedByOther = { status: "failed", sent: true, http_status: 403, error: { code: "api_error_response", http_status: 403, error_code: "InsufficientPrivileges", error_message: "The caller is not the owner.", error_text: "x".repeat(4096) } };

function deleteHandlers(failing, records = manyReports, outcome = ownedByOther) {
  return listHandlers({ "power-bi/11": () => completed({ value: records }), "power-bi/12": (values) => failing.includes(values["path:reportId"]) ? outcome : completed(null) });
}

const threeReports = manyReports.slice(0, 3);

const lakes = [
  { id: "lk-1", displayName: "C12_Lake", type: "Lakehouse" },
  { id: "lk-2", displayName: "C12_Lake", type: "SemanticModel" },
  { id: "lk-3", displayName: "Other", type: "Report" },
];

const moveLakes = { ...abc, "g1/path_parameters:itemId": { set: { where: { displayName: "C12_Lake" } } } };

const builtIn = [{ id: "c-0", displayName: "Starter", connectivityType: "PersonalCloud", connectionDetails: { type: "Built" } }, ...connectionRecords];

const removeEvery = { "g1/path_parameters:connectionId": { set: { where: { connectivityType: "PersonalCloud" } } } };

test("a record without a name is named by its first match_on value with one, else by its ID", () => {
  const source = { records: "response:value[]", name: "response:value[].displayName", identity: "response:value[].id", match_on: ["response:value[].displayName", "response:value[].connectionDetails.path"] };
  assert.equal(recordName({ id: "c-1", displayName: "Sales" }, source), "Sales");
  assert.equal(recordName({ id: "c-2", displayName: null, connectionDetails: { path: "C:\\Data" } }, source), "C:\\Data");
  assert.equal(recordName({ id: "c-3", displayName: "", connectionDetails: {} }, source), "c-3");
});

test("a record labelled by its identity member has no name whenever its list names records, also when that member is the name member", () => {
  const named = { records: "response:value[]", name: "response:value[].title", identity: "response:value[].title", match_on: [] };
  assert.deepEqual(recordNaming({ title: 7 }, named), { name: "7", member: "response:value[].title", unnamed: true });
  assert.deepEqual(recordNaming({ title: 7 }, { ...named, name: null }), { name: "7", member: "response:value[].title", unnamed: false });
});

test("a record with no name and no match_on value is named by the field the set was selected by", () => {
  const assignments = { records: "response:value[]", name: null, identity: "response:value[].id", match_on: [] };
  const record = { id: "ra-1", role: "Admin", principal: { displayName: "Kelly Smith" } };
  assert.equal(recordName(record, assignments), "ra-1");
  assert.equal(recordName(record, assignments, ["response:value[].principal.displayName"]), "Kelly Smith");
  assert.equal(recordName({ id: "ra-2", principal: {} }, assignments, ["response:value[].principal.displayName"]), "ra-2");
});

test("two records of a set with the same name are told apart by the member that differs, in the targets, the items and the records not done", async () => {
  const { start, call } = setup(listHandlers({ "fabric/2": () => completed({ value: lakes }), "fabric/7": (values) => values["path:itemId"] === "lk-2" ? ownedByOther : completed(null) }));
  const pending = await start(goal(["fabric/7"]), moveLakes);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(pending.confirmation.set.targets, [{ name: "C12_Lake", id: "lk-1", show: { type: "Lakehouse" } }, { name: "C12_Lake", id: "lk-2", show: { type: "SemanticModel" } }]);
  assert.equal(pending.confirmation.set.targets_listed, undefined);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual(done.items.map((item) => [item.item, item.id, item.show.type]), [["C12_Lake", "lk-1", "Lakehouse"], ["C12_Lake", "lk-2", "SemanticModel"]]);
  assert.deepEqual(done.not_completed.map((entry) => [entry.item, entry.id, entry.show.type]), [["C12_Lake", "lk-2", "SemanticModel"]]);
  const page = await call({ run_id: pending.run_id, read: { not_completed: true } });
  assert.equal(page.not_completed[0].show.type, "SemanticModel");
});

test("the confirmation of a write to one looked-up record names that record beside the request", async () => {
  const { start } = setup(namedHandlers());
  const pending = await start(goal(["fabric/71"]), byType("mysql"));
  assert.equal(pending.confirmation.set, undefined);
  assert.deepEqual(pending.confirmation.targets, [{ for: connectionRef, list: "/v1/connections", name: "CTU TPCDS", id: "n-1", show: { "connectionDetails.type": "MySql" } }]);
});

test("a selected record without a name is marked with the field its text came from, and the set counts such records", async () => {
  const { start } = setup(namedHandlers());
  const pending = await start(goal(["fabric/71"]), { [connectionRef]: { set: { where: { "connectionDetails.type": { none_of: ["SharePoint"] } } } } });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  const targets = pending.confirmation.set.targets;
  assert.deepEqual(targets.map((target) => [target.name, target.no_name ?? false, target.named_by]), [["CTU TPCDS", false, undefined], ["https://one.example/a", true, "connectionDetails.path"], ["https://one.example/b", true, "connectionDetails.path"], ["Archive", false, undefined]]);
  assert.equal(targets[1].show["connectionDetails.type"], "AzureBlobs");
  assert.match(pending.confirmation.set.unnamed, /^2 of the 4 selected records have no name/u);
  assert.match(pending.confirmation.set.conditions_read_as[0], /0 of the 4 selected records have no value for it\.$/u);
  const step = pending.steps.find((entry) => entry.step === connectionRef);
  assert.deepEqual(step.names, ["CTU TPCDS", "https://one.example/a", "https://one.example/b", "Archive"]);
  assert.deepEqual([step.no_name_count, step.no_name], [2, [{ name: "https://one.example/a", named_by: "connectionDetails.path" }, { name: "https://one.example/b", named_by: "connectionDetails.path" }]]);
  assert.match(step.no_name_says, /^2 of the 4 records listed in names have no name/u);
});

test("the records a read goal lists are marked the same way when they have no name, and a list whose records all have names is not marked", async () => {
  const { start } = setup(namedHandlers());
  const listed = await start(goal(["fabric/70"]), {});
  assert.equal(listed.status, "completed", JSON.stringify(listed.stop));
  const named = setup(listHandlers());
  const plain = await named.start(goal(["fabric/2"]), abc);
  for (const step of plain.steps) assert.equal(step.no_name, undefined);
});

test("every form of a set condition is read back as a sentence in the confirmation", async () => {
  const said = async (where) => (await chosen(where)).pending.confirmation.set.conditions_read_as;
  assert.deepEqual(await said({ [lastUsed]: { before: "2026-01-01" } }), [`${lastUsed} is earlier than 2026-01-01T00:00:00.000Z, when the day "2026-01-01" begins in UTC. A record without a value that can be read is not selected.`]);
  assert.deepEqual(await said({ [lastUsed]: { after: "2026-01-01" } }), [`${lastUsed} is 2026-01-02T00:00:00.000Z or later, which is after the whole day "2026-01-01" in UTC. A record without a value that can be read is not selected.`]);
  assert.deepEqual(await said({ [lastUsed]: { after: "2025-12-31T00:00:00+02:00", before: "2026-01-01T12:00:00Z" } }), [`${lastUsed} is later than 2025-12-30T22:00:00.000Z (stated as "2025-12-31T00:00:00+02:00"). A value equal to it is not selected. ${lastUsed} is earlier than 2026-01-01T12:00:00.000Z (stated as "2026-01-01T12:00:00Z"). A value equal to it is not selected. A record without a value that can be read is not selected.`]);
  assert.deepEqual(await said({ [lastUsed]: { absent: true } }), [`${lastUsed} has no value. Only records without it are selected. 2 of the 2 selected records have no value for it.`]);
  assert.deepEqual(await said({ [lastUsed]: { before: "2026-01-01", or_absent: true } }), [`${lastUsed} is earlier than 2026-01-01T00:00:00.000Z, when the day "2026-01-01" begins in UTC. A record without a value is selected as well. 2 of the 6 selected records have no value for it.`]);
  assert.deepEqual(await said({ usageCount: { above: 0, below: 5 } }), ["usageCount is above 0; a value equal to it is not selected. usageCount is below 5; a value equal to it is not selected. A record without a value that can be read is not selected."]);
  assert.deepEqual(await said({ "bindings[].boundDateTime": { before: "2025-01-01" } }), ['at least one element of bindings[].boundDateTime is earlier than 2025-01-01T00:00:00.000Z, when the day "2025-01-01" begins in UTC. A record without a value that can be read is not selected.']);
  assert.deepEqual(await said({ displayName: "old" }), ['displayName equals "old" as a whole text, ignoring case and outer spaces; a part of a text does not match. A record without it is not selected.']);
});

test("a fixed value, a looked-up record and a child-list condition are read back as sentences too", async () => {
  const fixed = await itemsBy({ type: "report" });
  assert.deepEqual(fixed.view.confirmation.set.conditions_read_as, ['type is exactly "Report". A record without it is not selected.']);
  const inFolder = await itemsBy({ folderId: { match: { displayName: "Archive" } } });
  assert.deepEqual(inFolder.view.confirmation.set.conditions_read_as, ["folderId is Archive (ID f-2). A record without it is not selected."]);
  const { start } = setup(refreshHandlers());
  const pending = await start(refreshGoal, failedRefresh);
  assert.deepEqual(pending.confirmation.set.conditions_read_as, ['at least one record of Datasets_GetRefreshHistoryInGroup (power-bi/183) read for the record meets all of this: status equals "Failed" as a whole text, ignoring case and outer spaces; a part of a text does not match. A record without it is not selected. It does not mean the latest record of that list.']);
});

test("a list of names cut at the limit says how many are listed", async () => {
  const many = Array.from({ length: runLimits.max_names + 5 }, (_, index) => ({ id: `q-${index}`, name: `Report ${index}` }));
  const { start } = setup(listHandlers({ "power-bi/11": () => completed({ value: many }), "power-bi/12": () => completed(null) }));
  const pending = await start(deleteGoal, deleteAll);
  const step = pending.steps.find((entry) => entry.step === "g1/path_parameters:reportId");
  assert.deepEqual([step.selected, step.names.length, step.names_listed], [many.length, runLimits.max_names, runLimits.max_names]);
  assert.deepEqual([pending.confirmation.set.count, pending.confirmation.set.targets.length, pending.confirmation.set.targets_listed], [many.length, runLimits.max_names, runLimits.max_names]);
});

test("a request that cannot be composed stops with the record's name and each violation in words, and keeps the raw violations as facts", async () => {
  const error = { code: "invalid_input", violations: [{ key: "path:reportId", path: "path:reportId", code: "constraint_violated", bound: "format" }, { key: "body:name", path: "body:name", code: "missing_required" }] };
  const { start } = setup({ ...listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": () => completed(null) }), refuseCompose: (id, values) => id === "power-bi/12" && values["path:reportId"] === "m-1" ? error : false });
  const stopped = await start(deleteGoal, deleteAll);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "compose_refused");
  assert.equal(stopped.stop.detail, "The request for power-bi/12 could not be composed for Report 1: path:reportId does not have the format its contract asks for. body:name is required and has no value.");
  assert.deepEqual(stopped.stop.facts, { operation: "power-bi/12", record: "Report 1", error });
  const plain = setup({ ...listHandlers(), refuseCompose: (id) => id === "fabric/20" });
  const single = await plain.start(goal(["fabric/20"]), { "g1/body:displayName": { value: "Lab" } });
  assert.equal(single.stop.detail, "The request for fabric/20 could not be composed: the composer answered invalid_input.");
});

test("an excluded value no record has says the set would be the records that meet the other conditions, and lists their values first", async () => {
  const alone = await connectionsBy({ "connectionDetails.type": { none_of: ["Oracle"] } });
  assert.match(alone.view.stop.detail, /the set would be every record\. Nothing was sent/u);
  const beside = await connectionsBy({ "connectionDetails.type": { none_of: ["Oracle"] }, displayName: "Lake" });
  assert.equal(beside.view.stop.reason, "exclusion_unmatched");
  assert.match(beside.view.stop.detail, /the set would be the 1 records that meet the other stated conditions\. Nothing was sent/u);
  assert.match(beside.view.stop.detail, /Values of connectionDetails\.type in the list: AzureDataLakeStorage, /u);
});

test("an empty set from a plain value that records hold inside a longer text says so, counts them and lists their values first", async () => {
  const part = await workspacesBy({ displayName: "Test" });
  assert.equal(part.view.stop.reason, "empty_set");
  const holding = named.filter((workspace) => typeof workspace.displayName === "string" && workspace.displayName.normalize("NFC").toLowerCase().includes("test")).length;
  assert.ok(holding > 0);
  assert.match(part.view.stop.detail, new RegExp(`Records read whose displayName contains "Test" inside a longer text: ${holding}\\. A plain value is compared with the whole text, so none of them was selected\\. If the person meant part of the text, state the condition as contains, starts_with or ends_with`, "u"));
  const nothing = await workspacesBy({ displayName: "Zebra" });
  assert.doesNotMatch(nothing.view.stop.detail, /inside a longer text/u);
});

test("a run without a set leaves out the empty item name, and a set confirmation before any write lists targets but not items", async () => {
  const { start, call } = setup(namedHandlers());
  const pending = await start(goal(["fabric/71"]), byType("mysql"));
  assert.equal("item" in pending.confirmation.writes[0].shown[0], false);
  assert.equal("item" in pending.outcome, false);
  const set = setup(deleteHandlers([]));
  const waiting = await set.start(deleteGoal, deleteAll);
  assert.equal(waiting.items, undefined);
  assert.equal(waiting.item_count, manyReports.length);
  assert.equal(waiting.confirmation.set.targets.length, manyReports.length);
  assert.equal(waiting.confirmation.writes[0].shown[0].item, "Report 0");
  const done = await set.call({ run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.equal(done.items.length, manyReports.length);
  const held = await call({ run_id: pending.run_id, read: { items: true } });
  assert.equal(held.total, 1);
});

test("a record the operation does not take is left out of a set and named under excluded with the reason, and nothing is sent for it", async () => {
  const { invoker, start, call } = setup(connectionHandlers({ "fabric/70": () => completed({ value: builtIn }), "fabric/26": () => completed(null) }));
  const pending = await start(goal(["fabric/26"]), removeEvery);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(pending.confirmation.set.targets.map((target) => target.name), ["Blob", "Site", "Page"]);
  assert.deepEqual(pending.confirmation.set.excluded, [{ says: 'Records left out because the operation does not take records whose id is one of ["c-0"]: Starter. Why: A test showed the service answers success for the built-in connection and removes nothing.', count: 1, names: ["Starter"] }]);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/26").map((entry) => entry.values["path:connectionId"]), ["c-1", "c-2", "c-4"]);
});

test("a record the operation does not take stops the run when the person names it, by name or by a chosen candidate, and a set of only such records is empty", async () => {
  const handlers = () => connectionHandlers({ "fabric/70": () => completed({ value: builtIn }), "fabric/26": () => completed(null) });
  const named = setup(handlers());
  const stopped = await named.start(goal(["fabric/26"]), { "g1/path_parameters:connectionId": { match: { displayName: "Starter" } } });
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop.reason, "element_requirement");
  assert.equal(stopped.stop.detail, 'The operation does not take records whose id is one of ["c-0"]; this named record is one: Starter. Why: A test showed the service answers success for the built-in connection and removes nothing. Nothing was sent.');
  assert.equal(stopped.confirmation, undefined);
  assert.equal(writes(named.invoker, "fabric/26").length, 0);
  const only = setup(handlers());
  const empty = await only.start(goal(["fabric/26"]), { "g1/path_parameters:connectionId": { set: { where: { "connectionDetails.type": "Built" } } } });
  assert.equal(empty.stop.reason, "empty_set");
  assert.match(empty.stop.detail, /Records left out because the operation does not take records whose id is one of \["c-0"\]: Starter\. Why: A test showed/u);
  assert.equal(writes(only.invoker, "fabric/26").length, 0);
  const fine = setup(handlers());
  const allowed = await fine.start(goal(["fabric/26"]), { "g1/path_parameters:connectionId": { match: { displayName: "Blob" } } });
  assert.equal(allowed.status, "needs_confirmation");
});

test("a confirmation shows a few requests in full with each target's ID and says how to page the rest, and discarding a large set returns a short reply", async () => {
  const many = Array.from({ length: 200 }, (_, index) => ({ id: `big-${index}`, name: `Report ${index}` }));
  const { start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: many }), "power-bi/12": () => completed(null) }));
  const pending = await start(deleteGoal, deleteAll);
  const write = pending.confirmation.writes[0];
  assert.deepEqual([write.requests, write.shown.length, write.shown_count], [200, runLimits.max_shown_writes, runLimits.max_shown_writes]);
  assert.deepEqual(write.shown.map((entry) => [entry.item, entry.id]), Array.from({ length: runLimits.max_shown_writes }, (_, index) => [`Report ${index}`, `big-${index}`]));
  assert.match(write.rest, /read \{"confirmation": true\}/u);
  assert.equal(pending.confirmation.set.targets.length, runLimits.max_names);
  const page = await call({ run_id: pending.run_id, read: { confirmation: true, offset: 150, limit: 100 } });
  assert.deepEqual([page.total, page.writes.length, page.writes[0].id], [200, 50, "big-150"]);
  assert.ok(JSON.stringify(pending).length < 14000, String(JSON.stringify(pending).length));
  const dropped = await call({ run_id: pending.run_id, discard: true });
  assert.ok(JSON.stringify(dropped).length < 700, JSON.stringify(dropped));
  assert.deepEqual([dropped.released, dropped.record_count, dropped.items, dropped.not_completed], [200, 200, undefined, undefined]);
});
