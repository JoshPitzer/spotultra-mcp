import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest, planView } from "../dist/src/planning/index.js";
import { documentOf } from "./fixtures/chains/catalog.mjs";
import { planningCorpus } from "./fixtures/chains/planning-corpus.mjs";
import { optionalOf, questionOf, rowsOf } from "./support/plan-groups.mjs";
import { refusedAs } from "./support/refusals.mjs";

const said = { basis: "rule:test", evidence: "test" };
const workspace = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };

function stated(id, statements, change = (document) => document) {
  const base = planningCorpus();
  const original = base.valueSource(id);
  const document = change(documentOf(id));
  const members = document.members.map((entry) => Object.hasOwn(statements, entry.member) ? { ...entry, if_omitted: statements[entry.member] } : entry);
  const loaded = { ...original, document: { ...document, members } };
  const valueSource = (other) => other === id ? loaded : base.valueSource(other);
  return { ...base, valueSource, layer: { ...base.layer, operation: valueSource } };
}

function plan(corpus, id, answers = {}) {
  return buildPlan(corpus, parsePlanRequest({ goal: { operations: [id] }, answers }));
}

function withoutOmitted({ if_omitted: _omitted, ...rest }) {
  return rest;
}

test("an optional input the service fills with a value when left out shows that value under if_omitted, keyed by its ref", async () => {
  const view = planView(await plan(stated("fabric/2", { "query_parameters:type": { value: "Report", ...said } }), "fabric/2", workspace));
  assert.ok(optionalOf(view).some((row) => row.ref === "g1/query_parameters:type"));
  assert.deepEqual(view.if_omitted, { "g1/query_parameters:type": { value: "Report" } });
});

test("an optional input that takes another input's value when left out names that input's ref in the same step", async () => {
  const view = planView(await plan(stated("fabric/21", { "body:description": { from: "path_parameters:workspaceId", ...said } }), "fabric/21"));
  assert.deepEqual(view.if_omitted, { "g1/body:description": { from: "g1/path_parameters:workspaceId" } });
});

test("an optional input with no single value shows its effect, and an input the plan does not list shows nothing", async () => {
  const corpus = stated("fabric/40", { "body:kind": { effect: "The kind is chosen by the service.", ...said }, "body:note": { effect: "No note is attached.", ...said } });
  const view = planView(await plan(corpus, "fabric/40"));
  assert.deepEqual(optionalOf(view).map((row) => row.ref), ["g1/body:kind"]);
  assert.deepEqual(view.if_omitted, { "g1/body:kind": { effect: "The kind is chosen by the service." } });
});

test("an optional input whose omission is not documented shows nothing beside one that is", async () => {
  const corpus = stated("fabric/42", { "body:ref.referenceType": { documented: false, basis: "rule:test" }, "body:ref.itemId": { value: "0", ...said } });
  const view = planView(await plan(corpus, "fabric/42"));
  assert.ok(optionalOf(view).some((row) => row.ref === "g1/body:ref.referenceType"));
  assert.deepEqual(view.if_omitted, { "g1/body:ref.itemId": { value: "0" } });
});

test("no if_omitted appears when no listed optional input has a documented omission", async () => {
  const view = planView(await plan(planningCorpus(), "fabric/2", workspace));
  assert.ok(optionalOf(view).some((row) => row.ref === "g1/query_parameters:type"));
  assert.equal(Object.hasOwn(view, "if_omitted"), false);
});

test("an optional input the caller answers leaves if_omitted", async () => {
  const corpus = stated("fabric/2", { "query_parameters:type": { value: "Report", ...said } });
  const view = planView(await plan(corpus, "fabric/2", { ...workspace, "g1/query_parameters:type": { value: "Lakehouse" } }));
  assert.equal(optionalOf(view).some((row) => row.ref === "g1/query_parameters:type"), false);
  assert.equal(Object.hasOwn(view, "if_omitted"), false);
});

test("the refusal of an unknown ref lists the optional input in valid_refs and carries no if_omitted", async () => {
  const corpus = stated("fabric/2", { "query_parameters:type": { value: "Report", ...said } });
  const refused = await plan(corpus, "fabric/2", { ...workspace, "g9/path_parameters:x": { value: "x" } }).then(() => undefined, (error) => error);
  assert.ok(refusedAs("g9/path_parameters:x", "no input in this plan has this ref")(refused));
  const reply = refused.details.reply;
  assert.ok(rowsOf(reply.valid_refs).some((row) => row.ref === "g1/query_parameters:type"));
  assert.deepEqual(Object.keys(reply).filter((key) => !["valid_refs", "forms", "values"].includes(key)), []);
});

test("an omission statement changes neither the plan digest, the inputs and steps a run uses, nor the optional and forms tables", async () => {
  const corpus = stated("fabric/2", { "query_parameters:type": { value: "Report", ...said } });
  const withStatement = await plan(corpus, "fabric/2", workspace);
  const without = await plan(planningCorpus(), "fabric/2", workspace);
  assert.equal(withStatement.plan_sha256, without.plan_sha256);
  assert.deepEqual(withoutOmitted(withStatement), withoutOmitted(without));
  const left = withStatement.inputs.find((entry) => entry.ref === "g1/query_parameters:type");
  assert.deepEqual([left.state, left.binding], ["left_out", undefined]);
  const shown = planView(withStatement);
  const plain = planView(without);
  assert.deepEqual(shown.optional, plain.optional);
  assert.deepEqual(shown.forms, plain.forms);
  assert.deepEqual(withoutOmitted(shown), plain);
});

test("the members of an unopened choice and a left-out discriminator show their omission statements", async () => {
  const corpus = stated("fabric/42", { "body:ref.referenceType": { value: "ById", ...said }, "body:ref.itemId": { effect: "The reference names no item.", ...said } });
  const view = planView(await plan(corpus, "fabric/42"));
  const choice = optionalOf(view).find((row) => row.ref === "g1/choice:body:ref");
  assert.ok(choice.form.members.includes("g1/body:ref.itemId"));
  assert.deepEqual(view.if_omitted, { "g1/body:ref.referenceType": { value: "ById" }, "g1/body:ref.itemId": { effect: "The reference names no item." } });
});

test("an optional member of a branch shows its omission statement while the choice is asked, and after the branch is chosen until it is answered", async () => {
  const mode = (document) => ({
    ...document,
    members: [...document.members, { member: "body:target.a.mode", required: false, kind: "person", basis: "rule:test", if_omitted: { documented: false, basis: "rule:test" } }],
    choices: document.choices.map((choice) => ({ ...choice, branches: choice.branches.map((branch) => branch.name === "a" ? { ...branch, members: [...branch.members, "body:target.a.mode"] } : branch) })),
  });
  const corpus = stated("fabric/40", { "body:target.a.mode": { value: "copy", ...said } }, mode);
  const open = planView(await plan(corpus, "fabric/40"));
  const branch = questionOf(open, "g1/choice:body:target").form.branch;
  assert.deepEqual(rowsOf(branch).find((row) => row.branch === "a").optional, ["mode"]);
  assert.deepEqual(open.if_omitted, { "g1/body:target.a.mode": { value: "copy" } });
  const chosen = { "g1/choice:body:target": { branch: "a" }, "g1/body:principal.id": { value: "0000-1111" } };
  const left = planView(await plan(corpus, "fabric/40", chosen));
  assert.deepEqual(left.if_omitted, { "g1/body:target.a.mode": { value: "copy" } });
  const answered = planView(await plan(corpus, "fabric/40", { ...chosen, "g1/body:target.a.mode": { value: "move" } }));
  assert.equal(Object.hasOwn(answered, "if_omitted"), false);
});
