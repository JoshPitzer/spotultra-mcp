import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadOperationCorpus, shared } from "@spotultra/server-core";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { loadSchedulePolicy } from "../dist/src/operations/schedule-policy.js";
import { scheduleOf } from "../dist/src/tools/schedule.js";
import { errors, tools } from "./support/config.mjs";
import { corpusRoot } from "./support/corpus.mjs";

const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
const checked = await checkOperations(corpus.catalog, []);
const policy = await loadSchedulePolicy(corpus, checked);
const file = shared.corpus.cli_schedules;
const settings = JSON.parse(readFileSync(join(corpusRoot, file), "utf8"));
const invalid = { code: errors.schedule_policy_invalid.code };
const fixture = (change) => {
  const doc = structuredClone(settings);
  change(doc);
  return { ...corpus, catalog: { ...corpus.catalog, readText: async name => {
    assert.equal(name, file);
    return JSON.stringify(doc);
  } } };
};

test("schedule choices agree with the independent tool schema, both routes and both scopes", () => {
  const tool = tools.find(t => t.key === "configure_refresh_schedule");
  assert.deepEqual([...policy.days].sort(), [...tool.input_schema.properties.days.items.enum].sort());
  assert.deepEqual(policy.members, { days: "days", times: "times", timezone: "localTimeZoneId", enabled: "enabled", notify: "notifyOption" });
  assert.deepEqual(policy.defaults, { days: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"], time: "06:30", enabled: true, notify: "NoNotification" });
  for (const [kind, ids] of [["refresh", [181, 182, 108, 109]], ["directquery", [175, 176, 102, 103]]]) {
    const { read, write } = policy.byKind(kind);
    assert.deepEqual([read.workspace, write.workspace, read.personal, write.personal].map(op => op.id), ids.map(n => "power-bi/" + n));
  }
  assert.equal(policy.byKind("constructor"), undefined);
  assert.ok(Object.isFrozen(policy) && Object.isFrozen(policy.defaults.days) && Object.isFrozen(policy.members));
});

test("the checked defaults belong to a single runtime and explicit values still win", async () => {
  const alternate = await loadSchedulePolicy(fixture(doc => {
    doc.defaults.days = ["Sunday"];
    doc.defaults.time = "23:30";
  }), checked);
  const args = { timezone: "UTC" };
  assert.deepEqual(scheduleOf(args, alternate), { days: ["Sunday"], times: ["23:30"], timezone: "UTC" });
  assert.deepEqual(scheduleOf(args, policy).times, ["06:30"]);
  assert.deepEqual(scheduleOf({ ...args, times: ["07:00", "07:00"] }, alternate).times, ["07:00"]);
  assert.throws(() => scheduleOf({ ...args, days: ["Other"] }, alternate), { code: errors.schedule_incomplete.code });
  assert.throws(() => scheduleOf({ ...args, time: "11:15" }, alternate), { code: errors.schedule_time_invalid.code });
});

test("invalid schedule defaults or alternate operations cannot reach the dispatcher", async () => {
  for (const change of [
    p => { p.defaults.time = "24:00"; },
    p => { p.defaults.time = "12:15"; },
    p => { p.defaults.days = ["Unknown"]; },
    p => { p.defaults.days = ["Monday", "Monday"]; },
    p => { p.defaults.notify = "Invalid"; },
    p => { p.defaults.enabled = false; },
    p => { p.refreshable.read = "read_model"; },
    p => { p.refreshable.write = "delete_model"; },
    p => { p.not_refreshable.write = p.refreshable.write; },
    p => { p.not_refreshable.kind = p.refreshable.kind; },
    p => { p.extra = {}; },
  ]) await assert.rejects(loadSchedulePolicy(fixture(change), checked), invalid, String(change));
});

test("loss of one operation or drift in any schedule response invalidates the policy", async () => {
  for (const role of [policy.refreshable, policy.not_refreshable]) {
    for (const binding of [role.read.workspace, role.write.workspace, role.read.personal, role.write.personal]) {
      const resolved = new Map(checked.resolved);
      const entry = resolved.get(binding.id);
      resolved.delete(binding.id);
      await assert.rejects(loadSchedulePolicy(corpus, { ...checked, resolved }), invalid, binding.id);
      const contract = structuredClone(entry.contract);
      if (contract.method === "GET") contract.responseVariants[0].root.members.find(m => m.name === "days").items.type = "integer";
      else contract.body.members.find(m => m.name === "value.days").items.enum_ref = 0;
      resolved.set(binding.id, { ...entry, contract });
      await assert.rejects(loadSchedulePolicy(corpus, { ...checked, resolved }), invalid, binding.id);
    }
  }
});
