import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner } from "./support/runtime.mjs";
import { createRunStore } from "../dist/src/runs/index.js";
import { recordIdentity, selectionTruth } from "../dist/src/runs/match.js";
import { ownerKey } from "@spotultra/server-core";
import { planningCorpus, fakeInvoker, completed, context, connectionHandlers } from "./fixtures/chains.mjs";
import { readAs, settledRunner } from "./support/runs.mjs";
import { refusedAs } from "./support/refusals.mjs";

const address = (field) => "response:value[]." + field;
const numberMeta = { quantity: "duration", unit: "seconds", semantics: "elapsed", precision: "decimal" };
const dateMeta = { quantity: "time", unit: "UTC", semantics: "instant", precision: "milliseconds" };
const condition = (member, compare = "value", extra = {}) => ({ member: address(member), compare, applied: "after-reading", ...extra });

function corpusFor(extra = [], edit = () => {}) {
  const corpus = planningCorpus();
  const loaded = corpus.valueSource("fabric/70");
  loaded.document = structuredClone(loaded.document);
  loaded.document.lists[0].conditions.push(...extra);
  edit(corpus);
  return corpus;
}

async function planned(where, corpus = corpusFor(), write = true) {
  const goal = { operations: [write ? "fabric/71" : "fabric/70"] };
  const ref = write ? "g1/path_parameters:connectionId" : "g1/list";
  const answers = { [ref]: { set: { where } } };
  const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
  return { goal, answers, plan, ref };
}

async function run(where, records, { corpus = corpusFor(), write = true, handlers = {} } = {}) {
  const request = await planned(where, corpus, write);
  assert.equal(request.plan.runnable, true, JSON.stringify([request.plan.questions, request.plan.blocked]));
  const invoker = fakeInvoker(connectionHandlers({ "fabric/70": () => completed({ value: records }), ...handlers }));
  const store = createRunStore();
  const runner = settledRunner(createRunner({ corpus, invoker, store }));
  const view = await runner.handle({ goal: request.goal, answers: request.answers}, context, new AbortController().signal);
  const state = store.run(view.run_id, ownerKey(context));
  assert.equal(invoker.sent.some((entry) => entry.id === "fabric/71"), false, "selection must send no write");
  const ids = write ? (view.confirmation?.set.targets ?? []).map((entry) => entry.id) : (view.result?.records ?? []).map((entry) => entry.id);
  return { view, ids, runner, invoker, request, state };
}

function undecidedOf(result) {
  assert.equal(result.view.steps, undefined);
  const said = (result.view.notes ?? []).map((note) => /(\d+) records have conditions that remain undetermined/u.exec(note)).find(Boolean);
  return said === undefined ? undefined : Number(said[1]);
}

function evidenceOf(result) {
  const selection = result.state.selections.get("g1");
  return selection.records.map((record) => ({ id: recordIdentity(record, result.request.plan.steps.find((step) => step.key === "g1").own[0].source) ?? null, matched_in: result.state.matched.get(record) }));
}

async function parity(where, records, expected, options = {}) {
  const preview = await run(where, records, options);
  const read = await run(where, records, { ...options, write: false });
  assert.deepEqual(preview.ids, expected, JSON.stringify(preview.view.error));
  assert.deepEqual(read.ids, expected, JSON.stringify(read.view));
  return preview;
}

function rows(values, field = "displayName") {
  return values.map((value, index) => ({ id: String(index), displayName: String(index), [field]: value }));
}

test("01 nested all_of shares a field, preserves exclusions and case folding on two schemas", async () => {
  const names = ["_claude_multi", "_claude_multi_test", "_claude_multi_demo", "_claude_multi_demo_copy", "other_workspace"];
  const predicate = { all_of: [{ starts_with: "_claude_multi" }, { none_of: ["_claude_multi_demo"] }] };
  for (const field of ["displayName", "connectionDetails.type"]) {
    const records = names.map((name, index) => ({ id: String(index), displayName: name.toUpperCase(), connectionDetails: { type: name.toUpperCase() } }));
    await parity({ [field]: predicate }, records, ["0", "1", "3"]);
    const typo = await run({ [field]: { all_of: [{ none_of: ["wanted"] }, { starts_with: "_claude_multi" }] } }, records);
    assert.equal(typo.view.error.code, "exclusion_unmatched");
  }
  await parity({ displayName: { all_of: [{ $or: ["Test", { starts_with: "dev_" }] }, { none_of: ["_claude_multi_demo"] }] } }, rows(["TEST", "dev_one", "_claude_multi_demo"]), ["0", "1"]);
});

test("02 record and field OR deduplicate, apply sibling AND and preserve array correlation", async () => {
  const records = [
    { id: "both", displayName: "dev_x_sandbox", kind: "File", people: [{ role: "Owner", name: "Lee" }] },
    { id: "neither", displayName: "other", kind: "File", people: [{ role: "Owner", name: "Sam" }, { role: "Viewer", name: "Lee" }] },
    { id: "wrong-kind", displayName: "dev_x", kind: "Other", people: [] },
    { id: "end", displayName: "x_sandbox", kind: "File", people: [{ role: "Owner", name: "Lee" }] },
  ];
  const corpus = corpusFor([condition("kind"), condition("people[].role"), condition("people[].name")]);
  const branches = [{ displayName: { starts_with: "dev_" } }, { displayName: { ends_with: "_sandbox" } }];
  await parity({ kind: "File", $or: branches }, records, ["both", "end"], { corpus });
  await parity({ kind: "File", displayName: { $or: branches.map((branch) => branch.displayName) } }, records, ["both", "end"], { corpus });
  await parity({ "people[].role": "Owner", $or: [{ "people[].name": "Lee" }, { displayName: "wanted" }] }, records, ["both", "end"], { corpus });
  const bad = { $or: [{ displayName: "Test" }, { unknown: "Test" }] };
  await assert.rejects(planned(bad, corpus), refusedAs("g1/path_parameters:connectionId/$or1", "set.where may name only the conditions under members"));
});

test("03 present complements absent, including arrays, zero, false, null, and empty text", async () => {
  const records = [{ id: "missing" }, ...rows([null, "", 0, false, "Test"], "value"), { id: "empty", values: [] }, { id: "array", values: [{ value: false }] }];
  const corpus = corpusFor([condition("value"), condition("values[].value")]);
  for (const field of ["value", "values[].value"]) {
    const read = await run({ [field]: { present: true } }, records, { corpus, write: false });
    const absent = await run({ [field]: { absent: true } }, records, { corpus, write: false });
    assert.deepEqual([...read.ids, ...absent.ids].sort(), records.map((record) => record.id).sort());
    assert.equal(read.ids.some((id) => absent.ids.includes(id)), false);
  }
  await parity({ value: { present: true } }, records, ["2", "3", "4"], { corpus });
});

test("04 numeric equality and inclusive intervals preserve strict boundaries and unreadables", async () => {
  const records = rows([-2, 0, 2.999, 3, 3.001, 4, "unreadable"], "usageCount");
  for (const [test, expected] of [[{ equal: 3 }, ["3"]], [{ at_least: 3, below: 4 }, ["3", "4"]], [{ at_least: 3, at_most: 4 }, ["3", "4", "5"]], [{ at_least: 3, at_most: 3 }, ["3"]], [{ at_most: 0 }, ["0", "1"]]]) {
    await parity({ usageCount: test }, records, expected);
  }
  for (const test of [{ above: 3, at_least: 3 }, { equal: 3, below: 4 }, { above: 3, at_most: 3 }, { at_least: 4, below: 3 }]) await assert.rejects(planned({ usageCount: test }), refusedAs("g1/path_parameters:connectionId/where:usageCount", "The comparison interval is empty or equality is combined with a bound", "a date or number condition is stated as an object"));
});

function childCorpus({ operation = "power-bi/183", coverage = true, newest = false, paging } = {}) {
  const corpus = corpusFor();
  const list = corpus.valueSource("fabric/70").document.lists[0];
  list.conditions.push(condition("id", "child_list", { basis: "fixture relationship", child: { operation, records: "response:value[]", context: [{ input: "path_parameters:groupId", value: "group" }, { input: "path_parameters:datasetId", from_member: address("id") }], coverage: { complete: coverage, basis: "fixture coverage" }, ordering: { member: address("startTime"), basis: "fixture recency is startTime", ...(newest ? { newest_first: true, tie_breaker: address("sequence"), tie_direction: "descending" } : {}) } } }));
  const loaded = corpus.valueSource(operation);
  loaded.document = structuredClone(loaded.document);
  loaded.document.lists = [{ records: "response:value[]", scope: "caller", paging: paging ?? { by: "none" }, show: [address("status")], conditions: [condition("status"), condition("itemId"), condition("startTime", "date", { comparison: dateMeta }), condition("endTime", "date", { comparison: dateMeta }), condition("sequence", "number", { comparison: numberMeta }), condition("timeout", "number", { comparison: numberMeta })] }];
  return corpus;
}

const parents = rows(["first", "second"]);
const failures = (count, itemId = "item") => Array.from({ length: count }, (_, index) => ({ status: "Failed", itemId, sequence: index, startTime: "2026-11-01T00:00:00Z" }));

test("a read goal's own list reports each record's ID by the list's key: one member, nested included, several members, or none", async () => {
  const keyed = parents.map((parent) => ({ ...parent, key: { value: `key-${parent.id}` } }));
  const cases = [
    [[address("key.value")], ["key-0", "key-1"]],
    [[address("id"), address("key.value")], [["0", "key-0"], ["1", "key-1"]]],
    [null, [null, null]],
    [[address("missing"), address("absent")], [null, null]],
  ];
  for (const [key, ids] of cases) {
    const corpus = childCorpus();
    corpus.valueSource("fabric/70").document.lists[0].key = key;
    const result = await run({ "power-bi/183": { count_where: { where: { status: "Failed" }, count: { at_least: 1 } } } }, keyed, { corpus, write: false, handlers: { "power-bi/183": () => completed({ value: failures(1) }) } });
    assert.deepEqual(result.ids, ["0", "1"], JSON.stringify(key));
    assert.deepEqual(evidenceOf(result).map((entry) => entry.id), ids, JSON.stringify(key));
  }
});

for (const operation of ["power-bi/183", "power-bi/186"]) {
  test(`05/06 count and distinct through reads and write previews on ${operation}`, async () => {
    const corpus = childCorpus({ operation });
    const histories = { "0": [...failures(1), { status: "Completed" }], "1": [...failures(4), { status: "Completed" }] };
    const options = { corpus, handlers: { [operation]: (values) => completed({ value: histories[values["path:datasetId"]] }) } };
    const where = (count, extra = {}, predicate = { status: "Failed" }) => ({ [operation]: { count_where: { where: predicate, count, ...extra } } });
    await parity(where({ equal: 1 }), parents, ["0"], options);
    await parity(where({ at_least: 2, at_most: 4 }), parents, ["1"], options);
    const distinct = await parity(where({ equal: 1 }, { distinct_by: "itemId" }), parents, ["0", "1"], options);
    assert.deepEqual(distinct.view.confirmation.set.targets.map((target) => [target.matched_in[0].count, target.matched_in[0].distinct_count]), [[1, 1], [4, 1]]);
    await parity(where({ equal: 4 }, {}, { $or: [{ status: "Failed" }, { sequence: { at_least: 0 } }] }), parents, ["1"], options);
    const empty = { ...options, handlers: { [operation]: () => completed({ value: [] }) } };
    await parity(where({ equal: 0 }, {}, {}), parents, ["0", "1"], empty);
    for (const invalid of [{ count_where: { count: { equal: 0 } } }, { count_where: { where: {}, count: { above: -1 } } }, { count_where: { where: {}, count: { equal: 1.5 } } }, { count_where: { where: {}, count: { equal: 1 }, extra: true } }, { count_where: { where: { unknown: "Failed" }, count: { equal: 0 } } }, { count_where: { where: {}, count: { equal: 1 }, distinct_by: "missing" } }]) await assert.rejects(planned({ [operation]: invalid }, corpus), refusedAs(["g1/path_parameters:connectionId/where:power-bi/183", "g1/path_parameters:connectionId/where:power-bi/186"], "Invalid expression, incompatible fields, or undeclared comparison", "count_where requires where and count, optional scalar distinct_by,", "set"));
  });

  test(`05/06 partial coverage and missing distinct values bound uncertainty on ${operation}`, async () => {
    const corpus = childCorpus({ operation, coverage: false });
    const data = [...failures(1, "A"), ...failures(1, "b"), ...failures(1, "B"), { status: "Failed" }];
    const options = { corpus, handlers: { [operation]: () => completed({ value: data }) } };
    const where = (count, distinct = false) => ({ [operation]: { count_where: { where: { status: "Failed" }, count, ...(distinct ? { distinct_by: "itemId" } : {}) } } });
    await parity(where({ at_least: 3 }), parents, ["0", "1"], options);
    const undecided = await run(where({ at_most: 4 }), parents, { ...options, write: false });
    assert.equal(undecidedOf(undecided), 2, JSON.stringify(undecided.view));
    const stopped = await run(where({ equal: 4 }), parents, options);
    assert.equal(stopped.view.confirmation, undefined);
    await parity({ $or: [{ displayName: "first" }, where({ equal: 2 })] }, parents, ["0"], options);
    const partly = await run({ $or: [{ displayName: "first" }, where({ at_most: 4 })] }, parents, { ...options, write: false });
    assert.deepEqual([partly.ids, undecidedOf(partly)], [["0"], 1], JSON.stringify(partly.view));
    const completeCorpus = childCorpus({ operation });
    const completeOptions = { ...options, corpus: completeCorpus };
    await parity(where({ at_least: 2 }, true), parents, ["0", "1"], completeOptions);
    const exact = await run(where({ equal: 2 }, true), parents, { ...completeOptions, write: false });
    assert.deepEqual(exact.ids, []);
    const impossible = await run(where({ at_least: 4 }, true), parents, { ...completeOptions, write: false });
    assert.deepEqual(impossible.ids, []);
    assert.equal(undecidedOf(impossible), undefined);
  });

  test(`07 latest tests the newest record before its predicate on ${operation}`, async () => {
    const corpus = childCorpus({ operation });
    const histories = { "0": [{ status: "Failed", startTime: "2026-11-01T00:00:00Z" }, { status: "Completed", startTime: "2026-11-02T00:00:00Z" }], "1": [{ status: "Completed", startTime: "2026-11-01T00:00:00Z" }, { status: "Failed", startTime: "2026-11-02T00:00:00Z" }] };
    const where = { [operation]: { latest_where: { where: { status: "Failed" } } } };
    await parity(where, parents, ["1"], { corpus, handlers: { [operation]: (values) => completed({ value: histories[values["path:datasetId"]] }) } });
    const tied = await run(where, parents, { corpus, write: false, handlers: { [operation]: () => completed({ value: [{ status: "Failed", startTime: "2026-11-01T00:00:00Z" }, { status: "Completed", startTime: "2026-11-01T00:00:00Z" }] }) } });
    assert.deepEqual(tied.ids, []);
    assert.equal(undecidedOf(tied), 2);
    const unsupported = childCorpus({ operation });
    delete unsupported.valueSource("fabric/70").document.lists[0].conditions.at(-1).child.ordering;
    await assert.rejects(planned(where, unsupported), refusedAs(["g1/path_parameters:connectionId/where:power-bi/183", "g1/path_parameters:connectionId/where:power-bi/186"], "latest_where requires one nonempty where and declared source ordering"));
  });
}

test("08 coalesce preserves fallback order, zero, unreadable first values and all absent", async () => {
  for (const [first, second, compare, test, records, expected] of [
    ["used", "created", "date", { before: "2026-01-01" }, [{ used: "2026-11-01", created: "2025-01-01" }, { created: "2025-01-01" }, { created: "2026-11-01" }, { used: "bad", created: "2025-01-01" }, {}], ["1"]],
    ["revised", "original", "date", { before: "2026-12-01" }, [{ revised: "2027-01-01", original: "2026-11-30" }, { original: "2026-11-30" }], ["1"]],
    ["override", "fallback", "number", { above: 0 }, [{ override: 0, fallback: 1 }, { fallback: 1 }, {}], ["1"]],
  ]) {
    const corpus = corpusFor([condition(first, compare, { comparison: compare === "date" ? dateMeta : numberMeta }), condition(second, compare, { comparison: compare === "date" ? dateMeta : numberMeta })]);
    const data = records.map((record, index) => ({ id: String(index), displayName: String(index), ...record }));
    const preview = await parity({ $coalesce: { fields: [first, second], test } }, data, expected, { corpus });
    assert.match(readAs(preview.view.confirmation.set)[0], new RegExp(first + ".*" + second));
    await assert.rejects(planned({ $coalesce: { fields: [first, first], test } }, corpus));
  }
});

test("09 per-record numeric and temporal operands select identical IDs in read and write preview", async () => {
  const corpus = corpusFor([condition("duration", "number", { comparison: numberMeta }), condition("timeout", "number", { comparison: numberMeta }), condition("size", "number", { comparison: { ...numberMeta, quantity: "storage", unit: "bytes" } }), condition("finished", "date", { comparison: dateMeta }), condition("due", "date", { comparison: dateMeta })]);
  const records = [{ id: "0", duration: 75, timeout: 60, finished: "2026-11-30T01:00:00Z", due: "2026-11-30T00:00:00Z" }, { id: "1", duration: 75, timeout: 90, finished: "2026-11-30T00:00:00Z", due: "2026-11-30T00:00:00Z" }, { id: "2", duration: 75 }];
  await parity({ duration: { above: { field: "timeout" } } }, records, ["0"], { corpus });
  await parity({ finished: { after: { field: "due" } } }, records, ["0"], { corpus });
  for (const field of ["size", "missing", "displayName"]) await assert.rejects(planned({ duration: { above: { field } } }, corpus), refusedAs("g1/path_parameters:connectionId/where:duration", "Invalid expression, incompatible fields, or undeclared comparison"));
});

test("invalid group forms and presence operands are rejected before reads", async () => {
  for (const where of [{ $or: [] }, { $or: [{ displayName: "Test" }] }, { $or: [{}, { displayName: "Test" }] }, { displayName: { all_of: [] } }, { displayName: { all_of: ["Test"] } }, { displayName: { all_of: ["Test", "Test"], contains: "Test" } }, { displayName: { present: false } }, { displayName: { present: true, contains: "Test" } }]) await assert.rejects(planned(where), refusedAs(["g1/path_parameters:connectionId", "g1/path_parameters:connectionId/where:displayName"], "A group must stand alone at field scope and contain at least two", "absent is stated as {"));
});

test("02 three-valued AND/OR resolves false and true despite unknown children", () => {
  const yes = condition("displayName", "value", { ref: "yes", value: "Test" });
  const no = condition("displayName", "value", { ref: "no", value: "wanted" });
  const unknown = condition("id", "child_list", { ref: "unknown", child: {} });
  const record = { id: "x", displayName: "Test" };
  const or = (left) => ({ ...condition("id"), branches: [[left], [unknown]] });
  assert.equal(selectionTruth(record, "response:value[]", [or(yes)], new Map()), true);
  assert.equal(selectionTruth(record, "response:value[]", [or(no)], new Map()), undefined);
  assert.equal(selectionTruth(record, "response:value[]", [no, unknown], new Map()), false);
  assert.equal(selectionTruth(record, "response:value[]", [yes, unknown], new Map()), undefined);
});

for (const operation of ["power-bi/183", "power-bi/186"]) {
  test(`05/06/07 pagination, distinct state and saved review survive restart on ${operation}`, async (t) => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createRunDisk } = await import("../dist/src/runs/index.js");
    const root = await mkdtemp(join(tmpdir(), "planner-filters-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const paging = { by: "offset", top: "query_parameters:$top", skip: "query_parameters:$skip", page_size: 2 };
    const corpus = childCorpus({ operation, paging });
    const form = corpus.form;
    corpus.form = async (id) => {
      const value = await form(id);
      return id === operation ? { ...value, slot_keys: new Set([...value.slot_keys, "query:$top", "query:$skip"]) } : value;
    };
    const history = [
      { status: "Failed", itemId: "A", startTime: "2026-11-01T00:00:00Z" },
      { status: "Failed", itemId: "B", startTime: "2026-11-02T00:00:00Z" },
      { status: "Failed", itemId: "a", startTime: "2026-11-03T00:00:00Z" },
      { status: "Completed", itemId: "C", startTime: "2026-11-04T00:00:00Z" },
    ];
    const request = await planned({ [operation]: { count_where: { where: { status: "Failed" }, distinct_by: "itemId", count: { equal: 2 } } } }, corpus);
    const invoker = fakeInvoker(connectionHandlers({ "fabric/70": () => completed({ value: parents }), [operation]: (values) => completed({ value: history.slice(values["query:$skip"], values["query:$skip"] + values["query:$top"]) }) }));
    const disk = createRunDisk(root);
    const first = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), disk }));
    const view = await first.handle({ goal: request.goal, answers: request.answers}, context, new AbortController().signal);
    assert.equal(view.status, "needs_confirmation", JSON.stringify(view.error));
    assert.deepEqual(view.confirmation.set.targets.map((target) => [target.id, target.matched_in[0].count, target.matched_in[0].distinct_count]), [["0", 3, 2], ["1", 3, 2]]);
    assert.deepEqual(invoker.sent.filter((entry) => entry.id === operation).map((entry) => entry.values["query:$skip"]), [0, 2, 4, 0, 2, 4]);
    first.close();
    await disk.releaseAll();
    const second = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), disk: createRunDisk(root) }));
    t.after(() => second.close());
    let resumed = await second.handle({ run_id: view.run_id, status: true }, context, new AbortController().signal);
    if (resumed.status === "running") { await second.idle(); resumed = await second.handle({ run_id: view.run_id, status: true }, context, new AbortController().signal); }
    assert.equal(resumed.status, "needs_confirmation", JSON.stringify(resumed));
    assert.deepEqual(resumed.confirmation.set.targets.map((target) => [target.id, target.matched_in[0].count, target.matched_in[0].distinct_count]), [["0", 3, 2], ["1", 3, 2]]);
    assert.equal(invoker.sent.some((entry) => entry.id === "fabric/71"), false);
    await parity({ [operation]: { latest_where: { where: { status: "Completed" } } } }, parents, ["0", "1"], { corpus, handlers: { [operation]: (values) => completed({ value: history.slice(values["query:$skip"], values["query:$skip"] + values["query:$top"]) }) } });
  });
}

test("07 empty and partial histories use explicit ordering proof and source tie breakers", async () => {
  const corpus = childCorpus();
  const where = { "power-bi/183": { latest_where: { where: { status: "Failed" } } } };
  const options = { corpus, write: false, handlers: { "power-bi/183": () => completed({ value: [] }) } };
  assert.deepEqual((await run(where, parents, options)).ids, []);
  const partial = [{ status: "Failed", startTime: "2026-11-01T00:00:00Z", sequence: 2 }];
  const uncertain = await run(where, parents, { ...options, handlers: { "power-bi/183": () => completed({ value: partial }, { complete: false }) } });
  assert.equal(undecidedOf(uncertain), 2);
  const ordered = childCorpus({ newest: true });
  await parity(where, parents, ["0", "1"], { corpus: ordered, handlers: { "power-bi/183": () => completed({ value: partial }, { complete: false }) } });
  await parity(where, parents, ["0", "1"], { corpus: ordered, handlers: { "power-bi/183": () => completed({ value: [...partial, { status: "Completed", startTime: partial[0].startTime, sequence: 1 }] }) } });
});

test("05 workspace items use their declared enum predicate and independent counts", async () => {
  const corpus = corpusFor([], (base) => {
    base.valueSource("fabric/70").document.lists[0].conditions.push(condition("id", "child_list", { basis: "fixture items", child: { operation: "fabric/2", records: "response:value[]", context: [{ input: "path_parameters:workspaceId", from_member: address("id") }] } }));
  });
  const options = { corpus, handlers: { "fabric/2": (values) => completed({ value: values["path:workspaceId"] === "0" ? [{ type: "Report" }, { type: "Lakehouse" }, { type: "Lakehouse" }, { type: "Lakehouse" }] : [{ type: "Report" }, { type: "Report" }] }) } };
  await parity({ "fabric/2": { count_where: { where: { type: "report" }, count: { equal: 1 } } } }, parents, ["0"], options);
});

test("09 child field operands remain in child scope and numeric strings use ordinary parsing", async () => {
  const corpus = childCorpus();
  const where = { "power-bi/183": { count_where: { where: { sequence: { above: { field: "timeout" } } }, count: { equal: 1 } } } };
  await parity(where, parents, ["0", "1"], { corpus, handlers: { "power-bi/183": () => completed({ value: [{ sequence: 75, timeout: "60" }, { sequence: 75, timeout: "90" }, { sequence: 75 }] }) } });
});

test("08 Boolean false supplies coalesce and fallback expressions nest within OR", async () => {
  const corpus = corpusFor([condition("firstFlag", "fixed_values", { values: [false, true] }), condition("secondFlag", "fixed_values", { values: [false, true] })]);
  const records = [{ id: "0", firstFlag: false, secondFlag: true }, { id: "1", secondFlag: true }, { id: "2", displayName: "Test" }];
  await parity({ $coalesce: { fields: ["firstFlag", "secondFlag"], test: true } }, records, ["1"], { corpus });
  await parity({ $or: [{ $coalesce: { fields: ["firstFlag", "secondFlag"], test: true } }, { displayName: "Test" }] }, records, ["1", "2"], { corpus });
});

test("05/06 retained windows, lower-bound evidence, missing distinct values and read errors", async () => {
  const corpus = childCorpus({ coverage: false });
  const child = corpus.valueSource("fabric/70").document.lists[0].conditions.at(-1).child;
  child.coverage.retained_from = address("startTime");
  const data = [
    { status: "Completed", itemId: "old", startTime: "2026-11-01T00:00:00Z" },
    ...["A", "B", "C"].map((itemId) => ({ status: "Failed", itemId, startTime: "2026-11-24T00:00:00Z" })),
    { status: "Failed", startTime: "2026-11-24T00:00:00Z" },
  ];
  const where = (count, distinct = false, window = false) => ({ "power-bi/183": { count_where: { where: { status: "Failed", ...(window ? { startTime: { after: "2026-11-23" } } : {}) }, count, ...(distinct ? { distinct_by: "itemId" } : {}) } } });
  const options = { corpus, handlers: { "power-bi/183": () => completed({ value: data }) } };
  const lower = await parity(where({ at_least: 3 }, true), parents, ["0", "1"], options);
  assert.match(lower.view.confirmation.set.targets[0].matched_in[0].says, /at least 3 observed/u);
  const exact = await run(where({ equal: 3 }, true, true), parents, { ...options, write: false });
  assert.equal(undecidedOf(exact), 2);
  await parity(where({ equal: 4 }, false, true), parents, ["0", "1"], options);
  const failed = await run(where({ at_least: 1 }), parents, { ...options, handlers: { "power-bi/183": () => ({ status: "failed", sent: true, http_status: 503, error: { code: "Unavailable" } }) } });
  assert.equal(failed.view.confirmation, undefined);
  assert.match(failed.view.error.message, /503/u);
});

test("06 five jobs for one item count once after filtering successful items", async () => {
  const corpus = childCorpus();
  const data = [...failures(5), { status: "Completed", itemId: "other" }];
  const found = await parity({ "power-bi/183": { count_where: { where: { status: "Failed" }, count: { equal: 1 }, distinct_by: "itemId" } } }, parents, ["0", "1"], { corpus, handlers: { "power-bi/183": () => completed({ value: data }) } });
  assert.equal(found.view.confirmation.set.targets[0].matched_in[0].count, 5);
  assert.equal(found.view.confirmation.set.targets[0].matched_in[0].distinct_count, 1);
});

test("01/02 reserved literal field addresses stay available and expression expansion is bounded", async () => {
  const corpus = corpusFor([condition("$or")]);
  await parity({ [address("$or")]: "Test" }, [{ id: "0", $or: "Test" }], ["0"], { corpus });
  await assert.rejects(planned({ $or: "Test" }, corpus));
  const fields = Array.from({ length: 9 }, (_, index) => "field" + index);
  const large = corpusFor(fields.map((field) => condition(field)));
  const nested = fields.reduceRight((branch, field) => ({ $or: [{ [field]: "Test", ...branch }, { [field]: "wanted", ...branch }] }), {});
  await assert.rejects(planned(nested, large), refusedAs("g1/path_parameters:connectionId/$or0/$or0/$or0/$or0/$or0/$or0/$or0/$or0/$or0", "Invalid expression, incompatible fields, or undeclared comparison"));
});


test("07 partial newest-first history proves a unique first timestamp when the page reaches an older record", async () => {
  const corpus = childCorpus();
  corpus.valueSource("fabric/70").document.lists[0].conditions.at(-1).child.ordering.newest_first = true;
  await parity({ "power-bi/183": { latest_where: { where: { status: "Failed" } } } }, parents, ["0", "1"], { corpus, handlers: { "power-bi/183": () => completed({ value: [{ status: "Failed", startTime: "2026-11-04T00:00:00Z" }, { status: "Completed", startTime: "2026-11-03T00:00:00Z" }] }, { complete: false }) } });
});


test("01 group answers given on the condition's own ref replace the set's and 08 aliases cannot repeat a fallback field", async () => {
  const corpus = corpusFor([condition("first", "number", { comparison: numberMeta }), condition("second", "number", { comparison: numberMeta })]);
  await assert.rejects(planned({ $coalesce: { fields: ["first", address("first")], test: { above: 0 } } }, corpus));
  const goal = { operations: ["fabric/71"] };
  const ref = "g1/path_parameters:connectionId";
  const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers: {
    [ref]: { set: { where: { displayName: { starts_with: "old" } } } },
    [ref + "/where:displayName"]: { value: { all_of: [{ starts_with: "new" }, { ends_with: "Test" }] } },
  } }));
  assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
});


test("01/02 field groups retain array-path absence semantics", async () => {
  const corpus = corpusFor([condition("values[].value")]);
  const records = [{ id: "empty", values: [] }, { id: "missing" }, { id: "match", values: [{ value: "Test" }] }, { id: "other", values: [{ value: "wanted" }] }];
  await parity({ "values[].value": { $or: [{ absent: true }, "Test"] } }, records, ["empty", "missing", "match"], { corpus });
});

for (const write of [false, true]) {
  test(`QA F3 child evidence retains fallback suppliers and right operands write=${write}`, async () => {
    const corpus = childCorpus();
    const cases = [
      [{ $coalesce: { fields: ["endTime", "startTime"], test: { after: "2026-11-03" } } }, [{ status: "Failed", startTime: "2026-11-04T00:00:00Z" }, { status: "Completed", startTime: "2026-11-01T00:00:00Z", endTime: "2026-11-01T01:00:00Z" }], "startTime"],
      [{ sequence: { above: { field: "timeout" } } }, [{ status: "Failed", sequence: 75, timeout: 60 }], "timeout"],
    ];
    for (const [predicate, data, member] of cases) {
      const result = await run({ "power-bi/183": { count_where: { where: predicate, count: { at_least: 1 } } } }, parents, { corpus, write, handlers: { "power-bi/183": () => completed({ value: data }) } });
      assert.deepEqual(result.ids, ["0", "1"]);
      const evidence = write ? result.view.confirmation.set.targets : evidenceOf(result);
      const child = evidence[0].matched_in[0].records[0];
      assert.equal(child[member], data[0][member]);
      if (member === "startTime") assert.deepEqual(child.coalesce, [{ fields: ["endTime", "startTime"], supplied_by: "startTime", value: data[0].startTime }]);
    }
  });
}

test("QA F4 numeric and temporal field OR use the field operators and operands", async () => {
  const corpus = corpusFor([condition("threshold", "number", { comparison: numberMeta }), condition("other", "number", { comparison: numberMeta }), condition("occurred", "date", { comparison: dateMeta })]);
  await parity({ threshold: { $or: [{ below: 0 }, { above: 10 }] } }, rows([-1, 5, 11], "threshold"), ["0", "2"], { corpus });
  await parity({ threshold: { $or: [{ below: 0 }, { above: { field: "other" } }] } }, [{ id: "0", threshold: 75, other: 60 }, { id: "1", threshold: 75, other: 90 }], ["0"], { corpus });
  await parity({ occurred: { $or: [{ before: "2026-01-01" }, { after: "2026-12-01" }] } }, rows(["2025-12-01", "2026-06-01", "2027-01-01"], "occurred"), ["0", "2"], { corpus });
  await assert.rejects(planned({ threshold: { all_of: [{ below: 0 }, { above: 10 }] } }, corpus));
});

test("QA F5 count validation rejects every empty nonnegative integer interval before reading", async () => {
  for (const count of [{ above: 2, below: 3 }, { below: 0 }, { above: 0, below: 1 }]) await assert.rejects(planned({ "power-bi/183": { count_where: { where: {}, count } } }, childCorpus()), refusedAs("g1/path_parameters:connectionId/where:power-bi/183", "The comparison interval is empty or equality is combined with a bound"));
  for (const count of [{ above: 2, at_most: 3 }, { at_least: 2, below: 3 }, { equal: 0 }]) assert.equal((await planned({ "power-bi/183": { count_where: { where: {}, count } } }, childCorpus())).plan.runnable, true);
});

test("QA F6 coalesce accepts membership and exclusions on its selected scalar", async () => {
  const corpus = corpusFor([condition("alias")]);
  const data = [{ id: "0", displayName: "Test", alias: "wanted" }, { id: "1", alias: "wanted" }, { id: "2", displayName: "Other", alias: "Test" }, { id: "3" }];
  await parity({ $coalesce: { fields: ["displayName", "alias"], test: { any_of: ["Test", "wanted"] } } }, data, ["0", "1"], { corpus });
  await parity({ $coalesce: { fields: ["displayName", "alias"], test: { none_of: ["Test", "wanted"] } } }, data, ["2", "3"], { corpus });
  const typo = await run({ $coalesce: { fields: ["displayName", "alias"], test: { none_of: ["Failed"] } } }, data, { corpus });
  assert.equal(typo.view.error.code, "exclusion_unmatched");
});

for (const operation of ["power-bi/183", "power-bi/186"]) {
  test(`count and distinct recover across a process restart during child page enumeration: ${operation}`, async (t) => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createRunDisk } = await import("../dist/src/runs/index.js");
    const root = await mkdtemp(join(tmpdir(), "planner-filter-midpage-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const corpus = childCorpus({ operation, paging: { by: "offset", top: "query_parameters:$top", skip: "query_parameters:$skip", page_size: 2 } });
    const form = corpus.form;
    corpus.form = async (id) => {
      const entry = await form(id);
      return id === operation ? { ...entry, slot_keys: new Set([...entry.slot_keys, "query:$top", "query:$skip"]) } : entry;
    };
    const history = [...failures(1, "A"), ...failures(1, "B"), ...failures(1, "a")];
    const invoker = fakeInvoker(connectionHandlers({ "fabric/70": () => completed({ value: parents.slice(0, 1) }), [operation]: (values) => completed({ value: history.slice(values["query:$skip"], values["query:$skip"] + values["query:$top"]) }) }));
    const send = invoker.send;
    let reached;
    const boundary = new Promise((resolve) => { reached = resolve; });
    invoker.send = async (entry, as, cut) => {
      if (`${entry.plane}/${entry.id}` !== operation || entry.display.body["query:$skip"] !== 2) return send(entry, as, cut);
      reached();
      return new Promise((_, reject) => {
        if (cut.aborted) reject(cut.reason);
        else cut.addEventListener("abort", () => reject(cut.reason), { once: true });
      });
    };
    const disk = createRunDisk(root);
    const first = createRunner({ corpus, invoker, store: createRunStore(), disk });
    const request = await planned({ [operation]: { count_where: { where: { status: "Failed" }, distinct_by: "itemId", count: { equal: 2 } } } }, corpus);
    const starting = first.handle({ goal: request.goal, answers: request.answers}, context, new AbortController().signal);
    await boundary;
    first.close();
    const started = await starting;
    await first.idle();
    await disk.releaseAll();
    invoker.send = send;
    const nextDisk = createRunDisk(root);
    const second = createRunner({ corpus, invoker, store: createRunStore(), disk: nextDisk });
    t.after(async () => { second.close(); await second.idle(); await nextDisk.releaseAll(); });
    let renewed = await second.handle({ run_id: started.run_id, status: true }, context, new AbortController().signal);
    if (renewed.status === "running") { await second.idle(); renewed = await second.handle({ run_id: started.run_id, status: true }, context, new AbortController().signal); }
    assert.equal(renewed.status, "needs_confirmation", JSON.stringify(renewed));
    assert.deepEqual(renewed.confirmation.set.targets.map((target) => [target.id, target.matched_in[0].count, target.matched_in[0].distinct_count]), [["0", 3, 2]]);
    assert.deepEqual(invoker.sent.filter((entry) => entry.id === operation).map((entry) => entry.values["query:$skip"]), [0, 0, 2]);
    assert.equal(invoker.sent.some((entry) => entry.id === "fabric/71"), false);
  });
}

for (const reverse of [false, true]) {
  test(`QA R2 repeated relationship evidence remains distinct and idempotent across resume reverse=${reverse}`, async (t) => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createRunDisk } = await import("../dist/src/runs/index.js");
    const root = await mkdtemp(join(tmpdir(), "planner-branch-evidence-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const corpus = childCorpus();
    const count = (status, distinct = false) => ({ "power-bi/183": { count_where: { where: { status }, count: { equal: 1 }, ...(distinct ? { distinct_by: "itemId" } : {}) } } });
    const branches = [count("Failed"), count("Completed"), count("Failed", true), { "power-bi/183": { latest_where: { where: { status: "Failed" } } } }];
    if (reverse) branches.reverse();
    const request = await planned({ $or: branches }, corpus);
    let interrupted = false;
    const invoker = fakeInvoker(connectionHandlers({ "fabric/70": () => completed({ value: parents }), "power-bi/183": (values) => {
      if (values["path:datasetId"] === "1" && !interrupted) {
        interrupted = true;
        return { status: "refused", sent: false, error: { code: "delegated_identity_unavailable" } };
      }
      return completed({ value: [{ status: values["path:datasetId"] === "0" ? "Failed" : "Completed", itemId: "A", startTime: "2026-11-29T00:00:00Z" }] });
    } }));
    const disk = createRunDisk(root);
    const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), disk }));
    t.after(() => runner.close());
    const signal = new AbortController().signal;
    const paused = await runner.handle({ goal: request.goal, answers: request.answers}, context, signal);
    assert.equal(paused.status, "paused", JSON.stringify(paused));
    const resumed = await runner.handle({ run_id: paused.run_id, continue: true }, context, signal);
    const expectedRefs = request.plan.inputs.find((input) => input.ref === request.ref).binding.where[0].branches.map((branch) => branch[0].ref);
    const verify = (view) => {
      assert.equal(view.status, "needs_confirmation", JSON.stringify(view));
      assert.deepEqual(view.confirmation.set.targets.map((target) => target.id), ["0", "1"]);
      for (const target of view.confirmation.set.targets) {
        assert.equal(target.matched_in.length, 4);
        assert.deepEqual(target.matched_in.map((entry) => entry.condition_ref), expectedRefs);
        assert.equal(new Set(target.matched_in.map((entry) => entry.condition_ref)).size, 4);
        assert.ok(target.matched_in.some((entry) => entry.distinct_count !== undefined));
        assert.ok(target.matched_in.some((entry) => entry.ordering !== undefined));
        const expectedStatus = target.id === "0" ? "Failed" : "Completed";
        assert.ok(target.matched_in.some((entry) => entry.outcome === "match" && entry.records[0].status === expectedStatus));
      }
    };
    verify(resumed);
    verify(await runner.handle({ run_id: paused.run_id, status: true }, context, signal));
    runner.close();
    await runner.idle();
    await disk.releaseAll();
    const nextDisk = createRunDisk(root);
    const next = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), disk: nextDisk }));
    t.after(async () => { next.close(); await next.idle(); await nextDisk.releaseAll(); });
    let reloaded = await next.handle({ run_id: paused.run_id, status: true }, context, signal);
    if (reloaded.status === "running") { await next.idle(); reloaded = await next.handle({ run_id: paused.run_id, status: true }, context, signal); }
    verify(reloaded);
    assert.deepEqual(reloaded.confirmation.set.targets.map((target) => target.matched_in), resumed.confirmation.set.targets.map((target) => target.matched_in));
    assert.equal(invoker.sent.some((entry) => entry.id === "fabric/71"), false);
  });
}

test("a filter takes any number of conditions", async () => {
  await parity({ displayName: { all_of: Array.from({ length: 1000 }, () => ({ contains: "keep" })) } }, rows(["keep_one", "other"]), ["0"]);
});

test("a history plan is bound to both the parent coverage and the child comparisons", async () => {
  const corpus = childCorpus();
  const parent = corpus.valueSource("fabric/70");
  const child = corpus.valueSource("power-bi/183");
  const where = { "power-bi/183": { latest_where: { where: { endTime: { after: { field: "startTime" } } } } } };
  async function digest() {
    for (const source of [parent, child]) source.sha256 = createHash("sha256").update(JSON.stringify(source.document)).digest("hex");
    const { plan } = await planned(where, corpus);
    assert.ok(plan.runnable);
    return plan.plan_sha256;
  }
  const original = await digest();
  const relationship = parent.document.lists[0].conditions.find(c => c.child?.operation === "power-bi/183").child;
  relationship.coverage = { complete: false, complete_below: 5, basis: "Limited history" };
  const limited = await digest();
  assert.notEqual(original, limited);
  for (const condition of child.document.lists[0].conditions) {
    if (condition.compare === "date") condition.comparison = { ...condition.comparison, precision: "seconds" };
  }
  assert.notEqual(await digest(), limited);
});
