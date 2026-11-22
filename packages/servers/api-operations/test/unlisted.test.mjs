import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest, planView } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { completed, connectionHandlers, context, fakeInvoker, planningCorpus } from "./fixtures/chains.mjs";
import { settledRunner } from "./support/runs.mjs";

const signal = new AbortController().signal;
const cloud = "gw-cloud";
const listed = [{ id: "gw-own", name: "Own" }];
const cloudSources = [
  { id: "ds-1", gatewayId: cloud, datasourceType: "Web", datasourceName: "Page" },
  { id: "ds-2", gatewayId: cloud, datasourceType: "Extension", datasourceName: "Other" },
  { id: "ds-3", gatewayId: cloud, datasourceType: "Web", datasourceName: "Site" },
];
const notFound = { status: "failed", sent: true, http_status: 404, error: { error_code: "NotFound" } };
const unauthorized = { status: "failed", sent: true, http_status: 401, error: { error_code: "PowerBINotAuthorizedException" } };

function handlers({ record = () => notFound, children = (values) => values["path:gatewayId"] === cloud ? completed({ value: cloudSources }) : notFound } = {}) {
  return {
    ...connectionHandlers(),
    "power-bi/70": () => completed({ value: listed }),
    "power-bi/71": children,
    "power-bi/72": record,
    "power-bi/73": () => completed(null),
    "power-bi/74": () => completed(null),
  };
}

function setup(overrides) {
  const corpus = planningCorpus();
  const invoker = fakeInvoker(handlers(overrides));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {} }));
  async function start(goal, answers) {
    const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
    return runner.handle({ plan_sha256: plan.plan_sha256, goal, answers }, context, signal);
  }
  const call = (request) => runner.handle(request, context, signal);
  return { corpus, invoker, start, call };
}

function goal(operations, need) {
  return { operations, need: { said: need } };
}

function gatewayById(id, said = `gateway ${id}`) {
  return { "g1/path_parameters:gatewayId": { from: "person", said, id } };
}

function sentIds(invoker) {
  return invoker.sent.map((entry) => entry.id);
}

function lookup(result) {
  return result.steps.find((step) => step.step === "g1/path_parameters:gatewayId");
}

test("an ID the list returns is used as before, without reading it again", async () => {
  const { invoker, start } = setup({ children: () => completed({ value: [] }) });
  const result = await start(goal(["power-bi/71"], "data sources on gateway gw-own"), gatewayById("gw-own"));
  assert.equal(result.status, "completed");
  assert.deepEqual(sentIds(invoker), ["power-bi/70", "power-bi/71"]);
  assert.equal(lookup(result).outside_list, undefined);
  assert.deepEqual(lookup(result).names, ["Own"]);
  assert.equal(result.notes, undefined);
});

test("an ID missing from its list is used when its record read returns that ID, and the run says so", async () => {
  const { invoker, start } = setup({ record: (values) => completed({ id: values["path:gatewayId"], name: "Cloud" }) });
  const result = await start(goal(["power-bi/71"], "data sources on gateway gw-cloud"), gatewayById(cloud));
  assert.equal(result.status, "completed");
  assert.deepEqual(sentIds(invoker), ["power-bi/70", "power-bi/72", "power-bi/71"]);
  const [report] = lookup(result).outside_list;
  assert.equal(report.id, cloud);
  assert.equal(report.list, "power-bi/70");
  assert.equal(report.list_complete, true);
  assert.deepEqual(report.proven_by, { operation: "power-bi/72", kind: "record", status: "completed", http_status: 200 });
  assert.deepEqual(report.tried, []);
  assert.deepEqual(lookup(result).names, ["Cloud"]);
  assert.equal(result.notes.length, 1);
  assert.match(result.notes[0], /^The ID gw-cloud is not in the list \/v1\.0\/myorg\/gateways \(power-bi\/70\); power-bi\/72 answered HTTP 200 for it, so it is used\.$/u);
});

test("a gateway its record read does not know is proven by reading its data sources, which the set then uses without a second read", async () => {
  const { invoker, start, call } = setup();
  const answers = {
    ...gatewayById(cloud, "every Web data source on gateway gw-cloud"),
    "g1/path_parameters:datasourceId": { from: "person", said: "every Web data source on gateway gw-cloud", set: { where: { datasourceType: "Web" } } },
    "g1/body:emailAddress": { from: "person", said: "give someone@example.com read access", value: "someone@example.com" },
  };
  const result = await start(goal(["power-bi/73"], "give someone@example.com read access to every Web data source on gateway gw-cloud"), answers);
  assert.equal(result.status, "needs_confirmation");
  assert.deepEqual(sentIds(invoker), ["power-bi/70", "power-bi/72", "power-bi/71"]);
  const [report] = lookup(result).outside_list;
  assert.deepEqual(report.proven_by, { operation: "power-bi/71", kind: "list", status: "completed", http_status: 200 });
  assert.deepEqual(report.tried, [{ operation: "power-bi/72", kind: "record", status: "failed", http_status: 404 }]);
  assert.equal(report.name, undefined);
  assert.deepEqual(lookup(result).names, ["gw-cloud (not in the list; name not available)"]);
  assert.match(result.notes[0], /power-bi\/71 answered HTTP 200 for it, so it is used\. Tried before that: power-bi\/72 HTTP 404\.$/u);
  const accepted = result.confirmation.accepted_outside_list;
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].step, "g1/path_parameters:gatewayId");
  assert.equal(accepted[0].id, cloud);
  assert.deepEqual(result.confirmation.set.targets.map((target) => target.id), ["ds-1", "ds-3"]);
  const done = await call({ run_id: result.run_id, confirm: result.confirmation.digest });
  assert.equal(done.status, "completed");
  const added = invoker.sent.filter((entry) => entry.id === "power-bi/73");
  assert.deepEqual(added.map((entry) => [entry.values["path:gatewayId"], entry.values["path:datasourceId"]]), [[cloud, "ds-1"], [cloud, "ds-3"]]);
});

test("an ID that no read confirms stops the run with what each read answered and sends nothing", async () => {
  const { invoker, start } = setup({ children: () => unauthorized });
  const answers = {
    ...gatewayById(cloud, "every Web data source on gateway gw-cloud"),
    "g1/path_parameters:datasourceId": { from: "person", said: "every Web data source on gateway gw-cloud", set: { where: { datasourceType: "Web" } } },
    "g1/body:emailAddress": { from: "person", said: "give someone@example.com read access", value: "someone@example.com" },
  };
  const result = await start(goal(["power-bi/73"], "give someone@example.com read access to every Web data source on gateway gw-cloud"), answers);
  assert.equal(result.status, "needs_answer");
  assert.equal(result.stop.reason, "id_not_confirmed");
  assert.equal(result.confirmation, undefined);
  assert.deepEqual(sentIds(invoker), ["power-bi/70", "power-bi/72", "power-bi/71"]);
  assert.match(result.questions[0].ask, /no read by ID confirmed it: power-bi\/72 HTTP 404, power-bi\/71 HTTP 401\. Nothing was sent\./u);
  assert.deepEqual(result.questions[0].facts.candidates.map((candidate) => candidate.name), ["Own"]);
});

test("a record a write would change is not accepted outside its list on a read under it alone", async () => {
  const refused = setup();
  const rename = { ...gatewayById(cloud, "rename gateway gw-cloud to Main"), "g1/body:name": { from: "person", said: "rename gateway gw-cloud to Main", value: "Main" } };
  const result = await refused.start(goal(["power-bi/74"], "rename gateway gw-cloud to Main"), rename);
  assert.equal(result.status, "stopped");
  assert.equal(result.stop.reason, "outside_list_target");
  assert.match(result.stop.detail, /^gw-cloud is not in the list \/v1\.0\/myorg\/gateways and only a read under it confirmed it, not a read of the record itself \(power-bi\/72 HTTP 404\)\. power-bi\/74 would change it/u);
  assert.equal(result.confirmation, undefined);
  assert.equal(refused.invoker.sent.filter((entry) => entry.id === "power-bi/74").length, 0);
  const allowed = setup({ record: (values) => completed({ id: values["path:gatewayId"], name: "Cloud" }) });
  const confirmed = await allowed.start(goal(["power-bi/74"], "rename gateway gw-cloud to Main"), rename);
  assert.equal(confirmed.status, "needs_confirmation");
  assert.equal(confirmed.confirmation.accepted_outside_list[0].proven_by.operation, "power-bi/72");
  assert.equal(allowed.invoker.sent.filter((entry) => entry.id === "power-bi/74").length, 0);
});

test("a name that matches nothing still stops with no match, says an unlisted record needs its ID, and reads nothing by ID", async () => {
  const { invoker, start } = setup();
  const result = await start(goal(["power-bi/71"], "data sources on gateway Cloud"), { "g1/path_parameters:gatewayId": { from: "person", said: "gateway Cloud", match: { name: "Cloud" } } });
  assert.equal(result.status, "needs_answer");
  assert.equal(result.stop.reason, "no_match");
  assert.match(result.questions[0].ask, /A record that is not in this list can be given only by its ID; the run then checks the ID by reading it\./u);
  assert.deepEqual(sentIds(invoker), ["power-bi/70"]);
});

test("a token issued for another list is still refused, and no read by ID is made for it", async () => {
  const { invoker, start } = setup();
  const asked = await start(goal(["power-bi/71"], "data sources on gateway Cloud"), { "g1/path_parameters:gatewayId": { from: "person", said: "gateway Cloud", match: { name: "Cloud" } } });
  const gateway = asked.questions[0].facts.candidates[0];
  const refused = await start(goal(["fabric/71"], "delete that one"), { "g1/path_parameters:connectionId": { from: "person", said: "that one", token: gateway.token } });
  assert.equal(refused.status, "stopped");
  assert.equal(refused.stop.reason, "token_unknown");
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/71" || entry.id === "fabric/72").length, 0);
});

test("only a plan with an identity given by ID reads more operations, so other plans keep their digest inputs", async () => {
  const corpus = planningCorpus();
  const byName = await buildPlan(corpus, parsePlanRequest({ goal: goal(["power-bi/71"], "data sources on gateway Own"), answers: { "g1/path_parameters:gatewayId": { from: "person", said: "gateway Own", match: { name: "Own" } } } }));
  assert.deepEqual(byName.operations.map((entry) => entry.id), ["power-bi/70", "power-bi/71"]);
  assert.ok(byName.steps.every((step) => step.if_unlisted === undefined));
  const byId = await buildPlan(corpus, parsePlanRequest({ goal: goal(["power-bi/71"], "data sources on gateway gw-cloud"), answers: gatewayById(cloud) }));
  assert.deepEqual(byId.operations.map((entry) => entry.id), ["power-bi/70", "power-bi/71", "power-bi/72"]);
  const view = planView(byId).steps.find((step) => step.step === "g1/path_parameters:gatewayId");
  assert.deepEqual(view.if_unlisted.reads.map((read) => [read.operation, read.kind]), [["power-bi/72", "record"], ["power-bi/71", "list"]]);
  assert.equal(typeof view.if_unlisted.says, "string");
  assert.notEqual(byName.plan_sha256, byId.plan_sha256);
});
