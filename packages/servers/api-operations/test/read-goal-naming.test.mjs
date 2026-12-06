import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";

const settings = [
  { settingName: "UsageMetricsTrackUserLevelInfo", title: "Show user data in usage metrics", enabled: true, canSpecifySecurityGroups: false, delegateToWorkspace: false, tenantSettingGroup: "Audit and usage settings" },
  { settingName: "AllowCapacityMetricsReportUserMask", title: "Show user names in capacity metrics", enabled: false, canSpecifySecurityGroups: false, delegateToWorkspace: false, tenantSettingGroup: "Audit and usage settings" },
  { settingName: "ASCollectQueryTextTelemetryTenantSwitch", title: "Collect query text telemetry", enabled: true, canSpecifySecurityGroups: false, delegateToWorkspace: true, tenantSettingGroup: "Audit and usage settings" },
  { settingName: "PublishToWeb", title: "Publish to web", enabled: false, canSpecifySecurityGroups: true, delegateToWorkspace: false, tenantSettingGroup: "Export and sharing settings" },
];
const chosen = settings.slice(0, 3);
const goal = { operations: ["fabric/98"] };
const answers = { "g1/list": { set: { where: { settingName: { any_of: chosen.map((setting) => setting.settingName) } } } } };

test("every list the corpus states with a key, name and match_on loads", async (t) => {
  const api = await corpusRuntime(t, async () => json({}));
  assert.equal(api.sources.status, "available", JSON.stringify(api.sources.failures.slice(0, 5)));
});

test("a read goal on tenant settings names its records by title and identifies them by settingName, as its list states", async (t) => {
  const api = await corpusRuntime(t, (address) => {
    assert.match(new URL(address).pathname, /\/admin\/tenantsettings$/u);
    return json({ value: settings });
  });
  const own = (await buildPlan(api.planning, parsePlanRequest({ goal, answers }))).steps.find((step) => step.key === "g1").own.source;
  assert.deepEqual([own.key, own.name, own.match_on], [["response:value[].settingName"], "response:value[].title", ["response:value[].title", "response:value[].settingName", "response:value[].tenantSettingGroup"]]);

  const plan = await operationHandlers.operation_plan(api, { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]).slice(0, 300));
  const run = await settledRun(api, { plan_sha256: plan.plan_sha256, goal, answers, select: ["response:value[].settingName", "response:value[].enabled"] }, signal);
  assert.equal(run.status, "completed", JSON.stringify(run.stop));
  const step = run.steps.find((entry) => entry.step === "g1");
  assert.deepEqual(step.names, chosen.map((setting) => setting.title));
  assert.equal(step.no_name_count, undefined, JSON.stringify(step.no_name));
  assert.equal(step.no_name_says, undefined);
});
