import assert from "node:assert/strict";
import test from "node:test";
import { completed, connectionHandlers } from "./fixtures/chains.mjs";
import { setup, goal, writes } from "./support/run-scenarios.mjs";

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

const names = (view) => view.confirmation.set.targets.map((target) => target.name);

const forms = [
  ["2025-06-01T10:00:00Z", true], ["2025-06-01T10:00:00.123Z", true], ["2025-06-01T10:00:00.1234567Z", true], ["2025-06-01T12:00:00+02:00", true], ["2025-06-01", true], ["2025-06-01T10:00:00", true],
  [1748772000, false], [1748772000000, false], ["/Date(1748772000000)/", false], ["6/1/2025 10:00:00 AM", false], ["June 1, 2025", false], ["", false], ["01.06.2025", false],
];

test("a date bound selects only records before or after it, compared as instants, and never a record with no readable value", async () => {
  const before = await chosen({ [lastUsed]: { before: "2026-01-01" } });
  assert.equal(before.pending.status, "needs_confirmation");
  assert.deepEqual(before.names, ["Old", "Eve", "Local", "Offset"]);
  assert.equal(writes(before.invoker, "fabric/71").length, 0);
  assert.deepEqual(before.invoker.sent.map((entry) => entry.id), ["fabric/70"]);
  assert.deepEqual(before.invoker.sent[0].values, {});
  const stated = before.pending.stated.find((entry) => entry.ref === "g1/path_parameters:connectionId");
  assert.deepEqual(stated.binding.where[0].tests, [{ operator: "before", operand: "2026-01-01" }]);
  assert.deepEqual((await chosen({ [lastUsed]: { after: "2026-01-01" } })).names, ["Next"]);
  assert.deepEqual((await chosen({ [lastUsed]: { after: "2026-01-01T00:00:00Z" } })).names, ["Late", "Next"]);
  assert.deepEqual((await chosen({ [lastUsed]: { before: "2026-01-01T00:00:00+02:00" } })).names, ["Old"]);
  assert.deepEqual((await chosen({ [lastUsed]: { after: "2025-12-30", before: "2026-01-02" } })).names, ["Eve", "Day", "Late", "Local", "Offset"]);
});

test("absent selects only records with no value and or_absent adds them to a bound", async () => {
  assert.deepEqual((await chosen({ [lastUsed]: { absent: true } })).names, ["Never", "Bare"]);
  assert.deepEqual((await chosen({ [lastUsed]: { before: "2026-01-01", or_absent: true } })).names, ["Old", "Eve", "Never", "Bare", "Local", "Offset"]);
  assert.deepEqual((await chosen({ usageCount: { absent: true } })).names, ["Next", "Bare"]);
});

test("a number bound compares numbers and canonical number text, below and above", async () => {
  assert.deepEqual((await chosen({ usageCount: { above: 3 } })).names, ["Eve", "Late", "Offset"]);
  assert.deepEqual((await chosen({ usageCount: { below: 3 } })).names, ["Old", "Never", "Local"]);
  assert.deepEqual((await chosen({ usageCount: { above: 0, below: 5 } })).names, ["Old", "Day", "Late"]);
  assert.deepEqual((await chosen({ usageCount: { below: 0, or_absent: true } })).names, ["Next", "Bare", "Local"]);
  assert.deepEqual((await chosen({ usageCount: { above: 3 }, [lastUsed]: { before: "2026-01-01" } })).names, ["Eve", "Offset"]);
});

test("a date inside an array is met by any element, and a bound nothing meets stops with an empty set", async () => {
  assert.deepEqual((await chosen({ "bindings[].boundDateTime": { before: "2025-01-01" } })).names, ["Offset"]);
  const none = await chosen({ [lastUsed]: { before: "2020-01-01" } });
  assert.equal(none.pending.status, "stopped");
  assert.equal(none.pending.stop.reason, "empty_set");
  assert.equal(writes(none.invoker, "fabric/71").length, 0);
});

test("confirming a date-selected set writes only the selected records", async () => {
  const { invoker, start, call } = setup(connectionHandlers({ "fabric/70": () => completed({ value: dated }) }));
  const pending = await start(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { set: { where: { [lastUsed]: { before: "2025-07-01" } } } } });
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(writes(invoker, "fabric/71").map((entry) => entry.values["path:connectionId"]), ["d-1"]);
});

test("a date in any ISO form is compared, and a value in any other form is never selected by a bound, by absent or by or_absent, and is counted with an example", async () => {
  const records = forms.map(([value], index) => used(`f-${index}`, `Form ${index}`, value));
  const pick = async (where) => {
    const { start } = setup(connectionHandlers({ "fabric/70": () => completed({ value: [...records, used("f-none", "None", null)] }) }));
    return start(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { set: { where } } });
  };
  const readableNames = forms.flatMap(([, readable], index) => readable ? [`Form ${index}`] : []);
  const unreadable = forms.filter(([, readable]) => !readable).length;
  const before = await pick({ [lastUsed]: { before: "2026-01-01" } });
  assert.deepEqual(names(before), readableNames);
  assert.deepEqual(before.confirmation.set.unreadable, [{ says: `${unreadable} of the ${forms.length} records that have a value for ${lastUsed} hold one that cannot be read as dates (for example 1748772000). Those records were not selected, and they are not counted as having no value.`, member: lastUsed, count: unreadable, example: 1748772000 }]);
  assert.deepEqual(names(await pick({ [lastUsed]: { after: "2020-01-01" } })), readableNames);
  assert.deepEqual(names(await pick({ [lastUsed]: { absent: true } })), ["None"]);
  assert.deepEqual(names(await pick({ [lastUsed]: { before: "2026-01-01", or_absent: true } })), [...readableNames, "None"]);
  const none = await pick({ [lastUsed]: { before: "2000-01-01" } });
  assert.equal(none.stop.reason, "empty_set");
  assert.match(none.stop.detail, new RegExp(`${unreadable} of the ${forms.length} records that have a value for`, "u"));
});

test("when every value of a date or number field is in a form that cannot be compared, the run stops and says so with an example instead of selecting nothing or everything", async () => {
  const records = [used("u-1", "One", "/Date(1748772000000)/", { usageCount: "many" }), used("u-2", "Two", "6/1/2025 10:00:00 AM", { usageCount: "a few" }), used("u-3", "Three", null, { usageCount: null })];
  const pick = async (where) => {
    const { invoker, start } = setup(connectionHandlers({ "fabric/70": () => completed({ value: records }) }));
    return { invoker, view: await start(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { set: { where } } }) };
  };
  for (const where of [{ [lastUsed]: { before: "2026-01-01" } }, { [lastUsed]: { before: "2026-01-01", or_absent: true } }, { [lastUsed]: { absent: true } }]) {
    const { invoker, view } = await pick(where);
    assert.equal(view.status, "stopped");
    assert.equal(view.stop.reason, "values_unreadable", JSON.stringify(where));
    assert.equal(view.stop.detail, `The values of ${lastUsed} in /v1/connections are not dates this server can compare: all 2 records that have one hold a value like "/Date(1748772000000)/". Nothing was selected and nothing was sent. The condition cannot be used on this list; select the records another way.`);
    assert.equal(writes(invoker, "fabric/71").length, 0);
  }
  const number = await pick({ usageCount: { above: 3 } });
  assert.equal(number.view.stop.reason, "values_unreadable");
  assert.match(number.view.stop.detail, /are not numbers this server can compare: all 2 records that have one hold a value like "many"/u);
});
