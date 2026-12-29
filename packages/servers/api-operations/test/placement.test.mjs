import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunStarter } from "./support/plan-and-start.mjs";
import { createRunner } from "./support/runtime.mjs";
import { createRunStore } from "../dist/src/runs/index.js";
import { assemble } from "../dist/src/runs/values.js";
import { requiredScopes, scopeAdvice } from "../../../server-core/dist/src/execution/scopes.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { candidateRows, settledRunner, writeRows } from "./support/runs.mjs";

const signal = new AbortController().signal;

function setup(handlers) {
  const corpus = planningCorpus();
  const invoker = fakeInvoker(handlers);
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {} }));
  async function plan(goal, answers) {
    return buildPlan(corpus, parsePlanRequest({ goal, answers }));
  }
  const start = createRunStarter(corpus, runner, context, signal);
  const call = (request) => runner.handle(request, context, signal);
  return { invoker, plan, start, call };
}

function goal(operations) {
  return { operations };
}

const parameters = [
  { name: "ServerName", currentValue: "dev-sql01" },
  { name: "ReportServer", currentValue: "dev-sql01" },
  { name: "BackupServer", currentValue: "dev-sql01-backup" },
  { name: "DatabaseName", currentValue: "SalesDB" },
];

const change = {
  "g1/body:updateDetails[].name": { set: { where: { currentValue: "dev-sql01" } } },
  "g1/body:updateDetails[].newValue": { value: "prod-sql01" },
};

test("a value stated once for every element of a filled list is placed in each element of the request", async () => {
  const { invoker, start, call } = setup({ "power-bi/80": () => completed({ value: parameters }), "power-bi/81": () => completed(null) });
  const result = await start(goal(["power-bi/81"]), change);
  assert.equal(result.status, "needs_confirmation");
  const expected = { "body:updateDetails": [{ name: "ServerName", newValue: "prod-sql01" }, { name: "ReportServer", newValue: "prod-sql01" }] };
  assert.deepEqual(writeRows(result)[0].body, expected);
  await call({ run_id: result.run_id, confirm: result.confirmation.digest });
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/81").map((entry) => entry.values), [expected]);
});

test("a value for list elements with nothing to give the list its elements is refused at plan time", async () => {
  const { plan } = setup({});
  const planned = await plan(goal(["power-bi/81"]), { "g1/body:updateDetails[].newValue": { value: "prod-sql01" } });
  assert.equal(planned.runnable, false);
  assert.equal(planned.blocked.length, 1);
  assert.equal(planned.blocked[0].ref, "g1/body:updateDetails[].newValue");
  assert.match(planned.blocked[0].detail, /^One value for every element of body:updateDetails\[\] was given, but no other input gives that list its elements/u);
});

test("a lookup that takes its context from the elements of a filled list is read with one element's value, not the whole list", async () => {
  const { invoker, plan, start } = setup(listHandlers());
  const answers = {
    "g1/path_parameters:workspaceId": { id: "ws-abc" },
    "g1/body:requests[].name": { value: "Shortcut" },
    "g1/body:requests[].target.workspaceId": { set: { where: { displayName: "ABC" } } },
    "g1/body:requests[].target.itemId": { match: { displayName: "Sales" } },
  };
  const planned = await plan(goal(["fabric/12"]), answers);
  assert.equal(planned.runnable, true, JSON.stringify([planned.questions, planned.blocked]));
  const result = await start(goal(["fabric/12"]), answers);
  assert.equal(result.status, "needs_confirmation", JSON.stringify(result.error));
  assert.deepEqual(invoker.composed.filter((entry) => entry.id === "fabric/2").map((entry) => entry.values["path:workspaceId"]), ["ws-abc"]);
  assert.deepEqual(writeRows(result)[0].body["body:requests"], [{ name: "Shortcut", target: { itemId: "it-1", workspaceId: "ws-abc" } }]);
});

test("an input whose source composes its value from members of the selected record is sent the composed value, whether matched or picked by token", async () => {
  const tables = [{ name: "orders", schema: "dbo", catalog: "Sales" }, { name: "orders", schema: "raw", catalog: "Sales" }, { name: "returns", schema: "dbo", catalog: "Sales" }];
  const { invoker, plan, start, call } = setup(listHandlers({ "fabric/17": () => completed({ tables }), "fabric/18": () => completed(null) }));
  const workspace = { "g1/path_parameters:workspaceId": { id: "ws-abc" } };
  const matched = await start(goal(["fabric/18"]), { ...workspace, "g1/path_parameters:table": { match: { name: "returns" } } });
  assert.equal(matched.status, "needs_confirmation", JSON.stringify(matched.error));
  await call({ run_id: matched.run_id, confirm: matched.confirmation.digest });
  const asked = await start(goal(["fabric/18"]), { ...workspace, "g1/path_parameters:table": { match: { name: "orders" } } });
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked.error));
  const answers = { ...workspace, "g1/path_parameters:table": { token: candidateRows(asked)[1].token } };
  const made = await plan(goal(["fabric/18"]), answers);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  const picked = await start(goal(["fabric/18"]), answers);
  assert.equal(picked.status, "needs_confirmation", JSON.stringify(picked.error));
  await call({ run_id: picked.run_id, confirm: picked.confirmation.digest });
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "fabric/18").map((entry) => entry.values["path:table"]), ["Sales.dbo.returns", "Sales.raw.orders"]);
});

test("request values never drop a value they cannot place, and an array alone is built exactly as before", () => {
  const slots = new Set(["body:updateDetails", "body:items"]);
  const unplaced = [];
  assert.deepEqual(assemble([{ member: "body:updateDetails[].newValue", value: "prod" }], slots, unplaced), {});
  assert.deepEqual(unplaced, ["body:updateDetails[].newValue"]);
  const before = [];
  assert.deepEqual(assemble([{ member: "body:items[].id", value: ["a", "b"] }, { member: "body:items[].type", value: ["Report", "Lakehouse"] }], slots, before), { "body:items": [{ id: "a", type: "Report" }, { id: "b", type: "Lakehouse" }] });
  assert.deepEqual(before, []);
  const reversed = [];
  assert.deepEqual(assemble([{ member: "body:updateDetails[].newValue", value: "prod" }, { member: "body:updateDetails[].name", value: ["A", "B"] }], slots, reversed), { "body:updateDetails": [{ name: "A", newValue: "prod" }, { name: "B", newValue: "prod" }] });
  assert.deepEqual(reversed, []);
});

const workspaces = [{ id: "ws-sales", name: "Sales" }, { id: "ws-finance", name: "Finance" }];
const adminItems = [
  { id: "it-1", name: "Lake 1", workspaceId: "ws-sales", creatorPrincipal: { displayName: "Kelly" } },
  { id: "it-2", name: "Pipe", workspaceId: "ws-sales", creatorPrincipal: { displayName: "Josh" } },
  { id: "it-3", name: "Lake 2", workspaceId: "ws-finance", creatorPrincipal: { displayName: "Kelly" } },
];
const created = { "g1/path_parameters:itemId": { set: { where: { "creatorPrincipal.displayName": "Kelly" } } } };

function adminHandlers(overrides = {}) {
  return {
    "fabric/90": () => completed({ workspaces }),
    "fabric/91": (values) => completed({ itemEntities: adminItems.filter((item) => values["query:workspaceId"] === undefined || item.workspaceId === values["query:workspaceId"]) }),
    "fabric/92": (values) => completed({ value: [{ principal: `${values["path:workspaceId"]}/${values["path:itemId"]}` }] }),
    ...overrides,
  };
}

test("a parent each selected record names is taken from that record, so a set spans every parent", async () => {
  const { invoker, plan, start } = setup(adminHandlers());
  const planned = await plan(goal(["fabric/92"]), created);
  assert.equal(planned.runnable, true);
  const parent = planned.inputs.find((input) => input.ref === "g1/path_parameters:workspaceId");
  assert.equal(parent.state, "same_record");
  assert.deepEqual(parent.binding, { kind: "same_record", anchor: "g1/path_parameters:itemId", record_member: "response:itemEntities[].workspaceId" });
  assert.deepEqual(planned.questions, []);
  const result = await start(goal(["fabric/92"]), created);
  assert.equal(result.status, "completed");
  const lists = invoker.sent.filter((entry) => entry.id === "fabric/91");
  assert.equal(lists.length, 1);
  assert.equal(lists[0].values["query:workspaceId"], undefined);
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/90").length, 0);
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "fabric/92").map((entry) => [entry.values["path:workspaceId"], entry.values["path:itemId"]]), [["ws-sales", "it-1"], ["ws-finance", "it-3"]]);
});

test("a parent the person names is still used as the list's filter", async () => {
  const { invoker, plan, start } = setup(adminHandlers());
  const answers = { ...created, "g1/path_parameters:workspaceId": { match: { name: "Sales" } } };
  const planned = await plan(goal(["fabric/92"]), answers);
  assert.equal(planned.inputs.find((input) => input.ref === "g1/path_parameters:workspaceId").state, "stated");
  const result = await start(goal(["fabric/92"]), answers);
  assert.equal(result.status, "completed");
  assert.equal(invoker.sent.find((entry) => entry.id === "fabric/91").values["query:workspaceId"], "ws-sales");
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "fabric/92").map((entry) => entry.values["path:itemId"]), ["it-1"]);
});

test("without an answer for the record the parent is still asked", async () => {
  const { plan } = setup(adminHandlers());
  const planned = await plan(goal(["fabric/92"]), {});
  assert.ok(planned.questions.some((question) => question.ref === "g1/path_parameters:workspaceId"));
});

test("a set from an unfiltered list that was not read to its end stops and never stands for every record", async () => {
  const { invoker, start } = setup(adminHandlers({ "fabric/91": () => completed({ itemEntities: adminItems }, { status: "in_progress", complete: false }) }));
  const result = await start(goal(["fabric/92"]), created);
  assert.equal(result.status, "stopped");
  assert.equal(result.error.code, "list_incomplete");
  assert.match(result.error.message, /\/v1\/admin\/items/u);
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/92").length, 0);
});

test("a refusal names Microsoft's reason instead of a missing permission when the account holds the documented scopes", () => {
  const documented = (...groups) => requiredScopes({ delegated_scopes: { kind: "required", all_of: groups.map((any_of) => ({ any_of })) } }, 403, {});
  const details = { http_status: 403, error_code: "DMTS_PowerBIDataMovementGatewayNotSupportedError", ...documented(["Dataset.ReadWrite.All"]) };
  const held = scopeAdvice(details, ["https://analysis.windows.net/powerbi/api/Dataset.ReadWrite.All", "https://analysis.windows.net/powerbi/api/Item.ReadWrite.All"]);
  assert.deepEqual(Object.keys(held).sort(), ["scope_hint", "scope_requirements_met"]);
  assert.equal(held.scope_requirements_met, true);
  assert.match(held.scope_hint, /^Microsoft's reason for this refusal is DMTS_PowerBIDataMovementGatewayNotSupportedError, which does not name a permission, and the signed-in account holds the scopes/u);
  const lacking = { ...details, error_code: "InsufficientScopes" };
  const none = scopeAdvice(lacking, ["https://analysis.windows.net/powerbi/api/Item.ReadWrite.All"]);
  assert.deepEqual(none.not_granted, ["Dataset.ReadWrite.All"]);
  assert.match(none.scope_hint, /lacks a grant in one or more required groups/u);
  const reports = ["https://analysis.windows.net/powerbi/api/Report.ReadWrite.All"];
  const alternative = scopeAdvice({ ...lacking, ...documented(["Report.ReadWrite.All", "Report.Read.All"]) }, reports);
  assert.equal(alternative.scope_requirements_met, true);
  assert.match(alternative.scope_hint, /meets the documented/u);
  const some = scopeAdvice({ ...lacking, ...documented(["Report.ReadWrite.All"], ["Dataset.ReadWrite.All"]) }, reports);
  assert.deepEqual([some.granted_scopes, some.not_granted, some.missing_scope_groups], [["Report.ReadWrite.All"], ["Dataset.ReadWrite.All"], [["Dataset.ReadWrite.All"]]]);
  assert.match(some.scope_hint, /lacks a grant in one or more required groups/u);
  const unknown = scopeAdvice(lacking, undefined);
  assert.match(unknown.scope_hint, /the app may lack them.*could not be checked/u);
  const { error_code: _code, ...unexplained } = details;
  assert.match(scopeAdvice(unexplained, []).scope_hint, /lacks a grant in one or more required groups/u);
  assert.match(scopeAdvice(unexplained, undefined).scope_hint, /the app may lack them/u);
  for (const code of ["FeatureNotAvailable", "DMTS_PowerBIDataMovementGatewayNotSupportedError", "CapacityNotActive", "ItemNotFound"]) {
    for (const held of [["https://analysis.windows.net/powerbi/api/Item.ReadWrite.All"], [], undefined]) {
      const other = scopeAdvice({ ...details, error_code: code }, held);
      assert.match(other.scope_hint, new RegExp(`^Microsoft's reason for this refusal is ${code}, which does not name a permission`, "u"), `${code} ${JSON.stringify(held)}`);
      assert.doesNotMatch(other.scope_hint, /may lack|consent/u);
    }
  }
  for (const code of ["InsufficientScopes", "InsufficientPrivileges", "Unauthorized", "PowerBINotAuthorizedException", "AccessDenied", "Forbidden"]) {
    assert.match(scopeAdvice({ ...details, error_code: code }, []).scope_hint, /lacks a grant in one or more required groups/u, code);
    assert.match(scopeAdvice({ ...details, error_code: code }, undefined).scope_hint, /the app may lack them/u, code);
  }
  assert.deepEqual(scopeAdvice({ http_status: 403 }, []), {});
});
