import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { candidateRows, settledRun, targetRows } from "./support/runs.mjs";

const settings = [
  { settingName: "UsageMetricsTrackUserLevelInfo", title: "Show user data in usage metrics", enabled: true, canSpecifySecurityGroups: false, delegateToWorkspace: false, tenantSettingGroup: "Audit and usage settings" },
  { settingName: "AllowCapacityMetricsReportUserMask", title: "Show user names in capacity metrics", enabled: false, canSpecifySecurityGroups: false, delegateToWorkspace: false, tenantSettingGroup: "Audit and usage settings" },
  { settingName: "ASCollectQueryTextTelemetryTenantSwitch", title: "Collect query text telemetry", enabled: true, canSpecifySecurityGroups: false, delegateToWorkspace: true, tenantSettingGroup: "Audit and usage settings" },
  { settingName: "PublishToWeb", title: "Publish to web", enabled: false, canSpecifySecurityGroups: true, delegateToWorkspace: false, tenantSettingGroup: "Export and sharing settings" },
];
const chosen = settings.slice(0, 3);
const goal = { operations: ["fabric/98"] };
const answers = { "g1/list": { set: { where: { settingName: { any_of: chosen.map((setting) => setting.settingName) } } } } };

test("a read goal on tenant settings names its records by title and identifies them by settingName, as its list states", async (t) => {
  const api = await corpusRuntime(t, (address) => {
    assert.match(new URL(address).pathname, /\/admin\/tenantsettings$/u);
    return json({ value: settings });
  });
  const own = (await buildPlan(api.planning, parsePlanRequest({ goal, answers }))).steps.find((step) => step.key === "g1").own[0].source;
  assert.deepEqual([own.key, own.name, own.match_on], [["response:value[].settingName"], "response:value[].title", ["response:value[].title", "response:value[].settingName", "response:value[].tenantSettingGroup"]]);

  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]).slice(0, 300));
  const run = await settledRun(api, { goal, answers, select: ["response:value[].settingName", "response:value[].enabled"] }, signal);
  assert.equal(run.status, "completed", JSON.stringify(run.error));
  assert.deepEqual(run.result.records, chosen.map((setting) => ({ settingName: setting.settingName, enabled: setting.enabled })));
  assert.equal(JSON.stringify(run).includes("no_name"), false);
});

test("a schedule is shown with the field its label comes from, among the candidates and in the confirmation, because its list has no name for it", async (t) => {
  const id = (number) => `aaaaaaaa-0000-4000-8000-00000000000${number}`;
  const schedule = (number, type) => ({ id: id(number), enabled: true, createdDateTime: "2027-01-01T00:00:00", configuration: { type, startDateTime: "2027-01-01T00:00:00", endDateTime: "2027-12-31T00:00:00", localTimeZoneId: "Eastern Standard Time", times: ["22:00"] }, owner: { id: id(9), type: "User" } });
  const api = await corpusRuntime(t, (address) => {
    const lists = { workspaces: [{ id: id(1), displayName: "Sales", type: "Workspace" }], items: [{ id: id(2), displayName: "Load", type: "Notebook", workspaceId: id(1) }], schedules: [schedule(3, "Daily"), schedule(4, "Weekly")] };
    const last = new URL(address).pathname.split("/").at(-1);
    return json(last === id(5) ? schedule(5, "Daily") : { value: lists[last] ?? [] });
  });
  const ref = "g1/path_parameters:scheduleId";
  const answered = { "g1/path_parameters:workspaceId": { id: id(1) }, "g1/path_parameters:itemId": { id: id(2) }, "g1/path_parameters:jobType": { value: "RunNotebook" } };
  const run = (answer) => settledRun(api, { goal: { operations: ["fabric/373"] }, answers: { ...answered, [ref]: answer } }, signal);
  const asked = await run({ match: { "configuration.localTimeZoneId": "Eastern Standard Time" } });
  assert.deepEqual(candidateRows(asked, ref).map((row) => [row.name, row.id, row.named_by, row.no_name]), [3, 4].map((number) => ["Eastern Standard Time", id(number), "configuration.localTimeZoneId", undefined]), JSON.stringify(asked));
  const pending = await run({ id: id(4) });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error));
  const target = targetRows(pending).find((row) => row.ref === ref);
  assert.deepEqual([target.name, target.id, target.named_by, target.no_name], ["Eastern Standard Time", id(4), "configuration.localTimeZoneId", undefined]);
  const outside = await run({ id: id(5) });
  assert.equal(outside.status, "needs_confirmation", JSON.stringify(outside.error));
  const found = targetRows(outside).find((row) => row.ref === ref);
  assert.deepEqual([found.id, found.named_by, found.no_name], [id(5), undefined, undefined]);
  assert.match(found.name, /not in the list; name not available/u);
});
