import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeFixtureOperation, writeCorpusFile as write } from "./support/synthetic-corpus.mjs";
import { createApiOperationsRuntime } from "./support/runtime.mjs";
import { operationHandlers } from "../dist/src/server/operations.js";
import { createCorpusExecutor, executionConfig, interleave, requestsConfig, sourcesConfig } from "@spotultra/server-core";
import { createPlanningCorpus } from "../dist/src/composition/planning.js";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { settledRun } from "./support/runs.mjs";
import { formOf, inputEntries, optionalEntries, rowsOf } from "./support/plan-groups.mjs";
import { expandedForm } from "./support/form-replies.mjs";
import { refusedAs } from "./support/refusals.mjs";
import { sharedRuntime } from "./support/corpus.mjs";
import { liveOperations, valueSourceOf } from "./support/generate.mjs";

const shape = sourcesConfig.shape;
const violations = sourcesConfig.errors.violations;
const planningErrors = JSON.parse(await readFile(new URL("../config/planning/errors.json", import.meta.url), "utf8"));
const planningTexts = JSON.parse(await readFile(new URL("../config/planning/texts.json", import.meta.url), "utf8"));
const tenant = "11111111-2222-4333-8444-555555555555";
const signal = new AbortController().signal;
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, same_record: lines, person: lines, content: lines, basis: "basis",
};
const text = (name, required = false) => ({ name, type: "string", required });
const member = (name, required = false) => ({ member: `body:${name}`, required, kind: "person", basis: "rule:test", ...(required ? {} : { if_omitted: { documented: false, basis: "rule:test" } }) });
const fixed = (name, values, required = false) => ({ member: `body:${name}`, required, kind: "fixed_values", source: { values }, basis: "rule:test", ...(required ? {} : { if_omitted: { documented: false, basis: "rule:test" } }) });
const at = (paths) => paths.map((path) => `body:${path}`);
const published = (discriminator) => discriminator.scope === undefined ? undefined : { member: `body:${discriminator.scope.path}`, values: discriminator.scope.values };
const choiceOf = (where, discriminator, applies, scope) => ({
  at: `body:${where}`, choose: "exactly_one", applies, selected_by: { member: `body:${discriminator.path}`, ownership: discriminator.ownership },
  branches: discriminator.branches.map((branch) => ({ value: branch.value, members: at(branch.members), required: at(branch.required) })), basis: "contract:discriminators",
  ...(scope === undefined ? {} : { scope }),
});
const unscoped = ({ scope: _scope, ...discriminator }) => discriminator;
const created = { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] };
const contract = (id, operation, path, body) => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: id, operation, method: "POST", path, host: "api.fabric.microsoft.com", execution_identity: "delegated_only",
  body: { required: true, root: { type: "object" }, additional_properties_allowed: false, ...body }, response: created,
});

const credentials = "credentialDetails.credentials";
const credential = (name) => `${credentials}.${name}`;
const connectivity = {
  path: "connectivityType", ownership: "person_owned", branches: [
    { value: "OnPremisesGateway", members: ["gatewayId", credential("credentialType"), credential("values")], required: ["gatewayId", credential("credentialType"), credential("values")] },
    { value: "ShareableCloud", members: [credential("credentialType")], required: [credential("credentialType")] },
    { value: "VirtualNetworkGateway", members: ["gatewayId", credential("credentialType")], required: ["gatewayId", credential("credentialType")] },
  ],
};
const credentialType = {
  path: credential("credentialType"), ownership: "person_owned", scope: { path: "connectivityType", values: ["ShareableCloud", "VirtualNetworkGateway"] }, branches: [
    { value: "Basic", members: [credential("username"), credential("password")], required: [credential("username")] },
    { value: "Key", members: [credential("key")], required: [credential("key")] },
    { value: "ServicePrincipal", members: [credential("tenantId"), credential("servicePrincipalClientId")], required: [credential("tenantId"), credential("servicePrincipalClientId")] },
    { value: "Anonymous", members: [], required: [] },
  ],
};
const secrets = ["username", "password", "key", "tenantId", "servicePrincipalClientId"];

const occurrence = (name) => `configuration.occurrence.${name}`;
const scheduleType = {
  path: "configuration.type", ownership: "person_owned", branches: [
    { value: "Cron", members: ["configuration.interval"], required: ["configuration.interval"] },
    { value: "Daily", members: ["configuration.times"], required: ["configuration.times"] },
    { value: "Monthly", members: ["configuration.times", occurrence("occurrenceType"), "configuration.recurrence"], required: ["configuration.times", occurrence("occurrenceType"), "configuration.recurrence"] },
  ],
};
const occurrenceType = {
  path: occurrence("occurrenceType"), ownership: "person_owned", scope: { path: "configuration.type", values: ["Monthly"] }, branches: [
    { value: "DayOfMonth", members: [occurrence("dayOfMonth")], required: [occurrence("dayOfMonth")] },
    { value: "OrdinalWeekday", members: [occurrence("weekIndex"), occurrence("weekday")], required: [occurrence("weekIndex"), occurrence("weekday")] },
  ],
};
const occurrenceMembers = ["dayOfMonth", "weekIndex", "weekday"];

const scopeIn = (options, scoped) => Object.hasOwn(options, "scope") ? options.scope : published(scoped);

const sensitive = { sensitivity: { kind: "credential", when: "always" } };
const typeOptional = { ...connectivity, branches: connectivity.branches.map((branch) => branch.value === "ShareableCloud" ? { ...branch, required: [] } : branch) };

function connections(id, options = {}) {
  const scoped = options.scoped ?? credentialType;
  const selector = options.connectivity ?? connectivity;
  return {
    contract: contract(id, `Connections_Create${id}`, `/v1/connections${id}`, {
      members: [
        text("connectivityType", true), text("gatewayId"), text(credential("credentialType")),
        { name: credential("values"), type: "array", required: false, items: { type: "object", members: [text("gatewayId", true), text("encryptedCredentials", true)] } },
        ...secrets.map((name) => ({ ...text(credential(name)), ...(options.sensitive?.includes(name) ? sensitive : {}) })),
      ],
      discriminators: [selector, scoped],
    }),
    source: {
      choices: [choiceOf("", selector, "always"), choiceOf(credentials, scoped, "when-present", scopeIn(options, scoped))],
      members: [
        fixed("connectivityType", selector.branches.map((branch) => branch.value), true), member("gatewayId"),
        fixed(credential("credentialType"), credentialType.branches.map((branch) => branch.value)), member(credential("values")),
        ...secrets.map((name) => member(credential(name))),
      ],
    },
  };
}

function schedules(id, options = {}) {
  const scoped = options.scoped ?? occurrenceType;
  return {
    contract: contract(id, `Schedules_Create${id}`, `/v1/schedules${id}`, {
      members: [
        { name: "configuration", type: "object", required: true, members: [
          text("type", true), text("startDateTime", true), { name: "interval", type: "integer", required: false }, text("times"), { name: "recurrence", type: "integer", required: false },
          { name: "occurrence", type: "object", required: false, members: [text("occurrenceType", true), { name: "dayOfMonth", type: "integer", required: false }, text("weekIndex"), text("weekday")] },
        ] },
      ],
      discriminators: [scheduleType, scoped],
    }),
    source: {
      choices: [choiceOf("configuration", scheduleType, "always"), choiceOf("configuration.occurrence", scoped, "when-present", scopeIn(options, scoped))],
      members: [
        fixed("configuration.type", scheduleType.branches.map((branch) => branch.value), true), member("configuration.startDateTime", true), member("configuration.interval"),
        member("configuration.times"), member("configuration.recurrence"),
        fixed(occurrence("occurrenceType"), occurrenceType.branches.map((branch) => branch.value)), ...occurrenceMembers.map((name) => member(occurrence(name))),
      ],
    },
  };
}

const disagreeing = {
  "fabric/73": { shape: "connections", says: "its values leave one out", build: (id) => connections(id, { scope: { member: "body:connectivityType", values: ["ShareableCloud"] } }) },
  "fabric/74": { shape: "connections", says: "the value source states none", build: (id) => connections(id, { scope: undefined }) },
  "fabric/75": { shape: "schedules", says: "the contract states none", build: (id) => schedules(id, { scoped: unscoped(occurrenceType), scope: { member: "body:configuration.type", values: ["Monthly"] } }) },
  "fabric/76": { shape: "schedules", says: "it names the enclosing selector in another location", build: (id) => schedules(id, { scope: { member: "query_parameters:configuration.type", values: ["Monthly"] } }) },
  "fabric/77": { shape: "schedules", says: "its values add one", build: (id) => schedules(id, { scope: { member: "body:configuration.type", values: ["Monthly", "Daily"] } }) },
};
const malformed = {
  "fabric/81": { build: (id) => connections(id, { scope: { member: "body:connectivityType", values: [] } }), violation: [violations.empty_list, ["$.choices[1].scope.values"]] },
  "fabric/82": { build: (id) => schedules(id, { scope: { member: "body:configuration.type", values: ["Monthly", "Monthly"] } }), violation: [violations.repeated_entry, ["\"Monthly\"", "$.choices[1].scope.values[1]"]] },
  "fabric/83": { build: (id) => connections(id, { scope: { member: "body:connectivityType", values: ["ShareableCloud", " "] } }), violation: [violations.wrong_type, ["pattern:non_blank", "$.choices[1].scope.values[1]"]] },
  "fabric/84": { build: (id) => schedules(id, { scope: { member: "body:configuration.type", values: [3] } }), violation: [violations.wrong_type, ["pattern:non_blank", "$.choices[1].scope.values[0]"]] },
  "fabric/85": { build: (id) => connections(id, { scope: { path: "connectivityType", member: "body:connectivityType", values: ["ShareableCloud", "VirtualNetworkGateway"] } }), violation: [violations.unknown_key, ["path", "$.choices[1].scope"]] },
  "fabric/86": { build: (id) => schedules(id, { scope: { member: "body:configuration.type" } }), violation: [violations.missing_key, ["values", "$.choices[1].scope"]] },
  "fabric/87": { build: (id) => connections(id, { scope: { member: "connectivityType", values: ["ShareableCloud", "VirtualNetworkGateway"] } }), violation: [violations.wrong_type, ["pattern:request_address", "$.choices[1].scope.member"]] },
  "fabric/88": { build: (id) => schedules(id, { scope: "body:configuration.type" }), violation: [violations.wrong_type, ["choice_scope", "$.choices[1].scope"]] },
};
const operations = {
  "fabric/71": connections("71"),
  "fabric/72": schedules("72"),
  "fabric/78": connections("78", { connectivity: typeOptional, sensitive: ["password", "key"] }),
  ...Object.fromEntries(Object.entries({ ...disagreeing, ...malformed }).map(([key, entry]) => [key, entry.build(key.split("/")[1])])),
};

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "scoped-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "scoped-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  const ids = { fabric: {} };
  for (const [key, operation] of Object.entries(operations)) {
    const id = key.split("/")[1];
    const document = operation.contract;
    ids.fabric[id] = { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" };
    await writeFixtureOperation(root, key, document);
    await write(root, `${key}/operation-contract/operation-contract-value-source.json`, { document: shape.documents.operation, plane: document.plane, spotultra_id: id, rules: "value-source-rules.json", ...operation.source });
    await write(root, `${key}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: document.plane, spotultra_id: id, members: [] });
    await write(root, `${key}/what-it-does.md`, `---\ncapability: things/${document.operation.toLowerCase()}\npath: ${document.path}\n---\n\n## What it does\n\n${document.operation}.\n`);
    await write(root, `${key}/search-terms.md`, `## Search terms\n\n1. ${document.operation}\n`);
  }
  await write(root, "index.json", { ids });
  await copyServiceDiagnostics(root);
  await write(root, sourcesConfig.layout.rules_file, rules);
  const sent = [];
  const runtime = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, invocation: async () => ({ tenant_id: tenant, account_id: "tester" }),
    credentials: { acquire: async () => "test-token" },
    fetch: async (_address, init) => {
      sent.push(JSON.parse(typeof init.body === "string" ? init.body : Buffer.from(init.body).toString("utf8")));
      return new Response(JSON.stringify({ id: "c-1" }), { status: 201, headers: { "content-type": "application/json" } });
    },
  });
  t.after(() => runtime.close());
  return {
    runtime, sent, downloads,
    plan: (request) => operationHandlers.operation_plan(runtime, request, signal),
    build: (request) => buildPlan(runtime.planning, parsePlanRequest(request)),
    run: (request) => settledRun(runtime, request, signal),
    form: (id) => operationHandlers.operation_form(runtime, { id }, signal),
    describe: (id) => operationHandlers.operation_describe(runtime, { id }, signal),
  };
}

const goal = (operation, values) => ({ goal: { operations: [operation] }, answers: Object.fromEntries(Object.entries(values).map(([name, value]) => [`g1/body:${name}`, { value }])) });
const asked = (made) => rowsOf(made.questions).map((entry) => entry.ref).sort();
const states = (built, names) => Object.fromEntries(names.map((name) => [name, built.inputs.find((input) => input.ref === `g1/body:${name}`)?.state]));
const shownStates = (made, names) => Object.fromEntries(names.map((name) => [name, inputEntries(made).find((entry) => entry.ref === `g1/body:${name}`)?.state]));
const unopened = (made) => optionalEntries(made).filter((entry) => entry.members !== undefined);
const notChosen = (names) => Object.fromEntries(names.map((name) => [name, "not_chosen"]));
const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };
const gateway = { gatewayId: "g-1", [credential("values")]: [{ gatewayId: "g-1", encryptedCredentials: "e-1" }] };
const start = { "configuration.startDateTime": "2026-12-01T08:00:00Z" };
const monthly = { ...start, "configuration.type": "Monthly", "configuration.times": "08:00", "configuration.recurrence": 1 };
const daily = { ...start, "configuration.type": "Daily", "configuration.times": "08:00" };
const stated = (scope) => scope === undefined ? planningErrors.scope_disagrees.none : interleave(planningErrors.scope_disagrees.scope, [scope.member, scope.values.join(planningTexts.list_separator)]);

test("under a cloud branch the scoped type is asked as a plain required value, its members are not chosen until it is answered, and then only the selected type's members are asked", async (t) => {
  const { plan, build, run, sent } = await setup(t);
  const open = await plan(goal("fabric/71", { connectivityType: "ShareableCloud" }));
  assert.deepEqual(asked(open), [`g1/body:${credential("credentialType")}`]);
  const openBuilt = await build(goal("fabric/71", { connectivityType: "ShareableCloud" }));
  assert.notEqual(openBuilt.questions[0].kind, "choice");
  assert.equal(formOf(open, `g1/body:${credential("credentialType")}`).branch, undefined);
  assert.equal(inputEntries(openBuilt).find((entry) => entry.ref === `g1/body:${credential("credentialType")}`).required, true);
  assert.deepEqual(states(await build(goal("fabric/71", { connectivityType: "ShareableCloud" })), secrets.map(credential)), notChosen(secrets.map(credential)));
  const basicRequest = goal("fabric/71", { connectivityType: "ShareableCloud", [credential("credentialType")]: "Basic" });
  const basic = await plan(basicRequest);
  assert.deepEqual(asked(basic), [`g1/body:${credential("username")}`]);
  const decided = [credential("key"), credential("tenantId"), credential("servicePrincipalClientId"), credential("values")];
  assert.deepEqual(states(await build(basicRequest), decided), notChosen(decided));
  const principalRequest = goal("fabric/71", { connectivityType: "VirtualNetworkGateway", gatewayId: "g-1", [credential("credentialType")]: "ServicePrincipal" });
  assert.deepEqual(asked(await plan(principalRequest)), [`g1/body:${credential("servicePrincipalClientId")}`, `g1/body:${credential("tenantId")}`]);
  assert.equal(states(await build(principalRequest), [credential("username")])[credential("username")], "not_chosen");
  const anonymous = await plan(goal("fabric/71", { connectivityType: "ShareableCloud", [credential("credentialType")]: "Anonymous" }));
  assert.deepEqual([anonymous.questions, anonymous.runnable], [undefined, true]);
  const request = goal("fabric/71", { connectivityType: "ShareableCloud", [credential("credentialType")]: "Basic", [credential("username")]: "u-1", [credential("password")]: "p-1" });
  const made = await plan(request);
  assert.equal(made.runnable, true, JSON.stringify(made.blocked));
  const pending = await run({ ...request });
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending));
  assert.equal((await run({ run_id: pending.run_id, confirm: pending.confirmation.digest })).status, "completed");
  assert.deepEqual(sent, [{ connectivityType: "ShareableCloud", credentialDetails: { credentials: { credentialType: "Basic", username: "u-1", password: "p-1" } } }]);
});

test("under the on-premises branch the scoped choice asks for none of its members, with or without a type, and the branch's own members are asked", async (t) => {
  const { plan, build, run, sent } = await setup(t);
  const missingRequest = goal("fabric/71", { connectivityType: "OnPremisesGateway", gatewayId: "g-1", [credential("credentialType")]: "Basic" });
  assert.deepEqual(asked(await plan(missingRequest)), [`g1/body:${credential("values")}`]);
  assert.deepEqual(states(await build(missingRequest), secrets.map(credential)), notChosen(secrets.map(credential)));
  const untypedRequest = goal("fabric/71", { connectivityType: "OnPremisesGateway", ...gateway });
  assert.deepEqual(asked(await plan(untypedRequest)), [`g1/body:${credential("credentialType")}`]);
  assert.deepEqual(states(await build(untypedRequest), secrets.map(credential)), notChosen(secrets.map(credential)));
  const request = goal("fabric/71", { connectivityType: "OnPremisesGateway", [credential("credentialType")]: "Basic", ...gateway });
  const made = await plan(request);
  assert.deepEqual([made.questions, made.runnable], [undefined, true]);
  const pending = await run({ ...request });
  assert.equal((await run({ run_id: pending.run_id, confirm: pending.confirmation.digest })).status, "completed");
  assert.deepEqual(sent, [{ connectivityType: "OnPremisesGateway", gatewayId: "g-1", credentialDetails: { credentials: { credentialType: "Basic", values: gateway[credential("values")] } } }]);
  assert.ok(refusedAs("g1/body:credentialDetails.credentials.username", "the answers choose more than one branch where only one may be chosen")(await refusal(plan(goal("fabric/71", { connectivityType: "OnPremisesGateway", [credential("credentialType")]: "Basic", [credential("username")]: "u-1", ...gateway })))));
  const choice = goal("fabric/71", { connectivityType: "OnPremisesGateway", [credential("credentialType")]: "Basic", ...gateway });
  choice.answers[`g1/choice:body:${credentials}`] = { branch: "Basic" };
  assert.ok(refusedAs("g1/choice:body:credentialDetails.credentials", "no input in this plan has this ref")(await refusal(plan(choice))));
});

test("a scoped choice waits while the enclosing discriminator is not chosen", async (t) => {
  const { plan, build } = await setup(t);
  const waitingRequest = goal("fabric/71", { [credential("credentialType")]: "Basic" });
  assert.deepEqual(asked(await plan(waitingRequest)), ["g1/choice:body:"]);
  assert.deepEqual(states(await build(waitingRequest), [credential("username"), credential("password")]), { [credential("username")]: "awaiting_choice", [credential("password")]: "awaiting_choice" });
  const branch = goal("fabric/71", { [credential("credentialType")]: "Key" });
  branch.answers["g1/choice:body:"] = { branch: "ShareableCloud" };
  assert.deepEqual(asked(await plan(branch)), [`g1/body:${credential("key")}`]);
});

test("a schedule's occurrence choice applies only under the Monthly type, where its type is asked as a plain required value", async (t) => {
  const { plan, build } = await setup(t);
  const dayRequest = goal("fabric/72", { ...monthly, [occurrence("occurrenceType")]: "DayOfMonth" });
  assert.deepEqual(asked(await plan(dayRequest)), [`g1/body:${occurrence("dayOfMonth")}`]);
  assert.deepEqual(states(await build(dayRequest), [occurrence("weekIndex"), occurrence("weekday")]), notChosen([occurrence("weekIndex"), occurrence("weekday")]));
  const weekday = await plan(goal("fabric/72", { ...monthly, [occurrence("occurrenceType")]: "OrdinalWeekday" }));
  assert.deepEqual(asked(weekday), [`g1/body:${occurrence("weekIndex")}`, `g1/body:${occurrence("weekday")}`]);
  const open = await plan(goal("fabric/72", monthly));
  assert.deepEqual(asked(open), [`g1/body:${occurrence("occurrenceType")}`]);
  assert.notEqual((await build(goal("fabric/72", monthly))).questions[0].kind, "choice");
  assert.equal(formOf(open, `g1/body:${occurrence("occurrenceType")}`).branch, undefined);
  assert.deepEqual(states(await build(goal("fabric/72", monthly)), occurrenceMembers.map(occurrence)), notChosen(occurrenceMembers.map(occurrence)));
  const outside = await plan(goal("fabric/72", daily));
  assert.deepEqual([outside.questions, outside.runnable], [undefined, true]);
  assert.deepEqual(states(await build(goal("fabric/72", daily)), [occurrence("occurrenceType"), ...occurrenceMembers.map(occurrence)]), notChosen([occurrence("occurrenceType"), ...occurrenceMembers.map(occurrence)]));
  assert.ok(refusedAs("g1/body:configuration.occurrence.dayOfMonth", "the answers choose more than one branch where only one may be chosen")(await refusal(plan(goal("fabric/72", { ...daily, [occurrence("dayOfMonth")]: 3 })))));
  assert.ok(refusedAs("g1/body:configuration.occurrence.occurrenceType", "the answers choose more than one branch where only one may be chosen")(await refusal(plan(goal("fabric/72", { ...daily, [occurrence("occurrenceType")]: "DayOfMonth" })))));
  assert.deepEqual(asked(await plan(goal("fabric/72", { ...start, "configuration.type": "Cron" }))), ["g1/body:configuration.interval"]);
  assert.deepEqual(asked(await plan(goal("fabric/72", start))), ["g1/choice:body:configuration"]);
  assert.equal(states(await build(goal("fabric/72", start)), [occurrence("dayOfMonth")])[occurrence("dayOfMonth")], "awaiting_choice");
});

test("inputs leaves out the members of a decided choice's other branches, and optional lists a choice not yet open once, with its branches and every member that opens it", async (t) => {
  const { plan, build } = await setup(t);
  const members = credentialType.branches.flatMap((branch) => branch.members);
  const open = await plan(goal("fabric/71", { connectivityType: "ShareableCloud" }));
  const openBuilt = await build(goal("fabric/71", { connectivityType: "ShareableCloud" }));
  assert.deepEqual(shownStates(openBuilt, members), Object.fromEntries(members.map((name) => [name, undefined])));
  assert.deepEqual(asked(open), [`g1/body:${credential("credentialType")}`]);
  assert.deepEqual(unopened(openBuilt), []);
  const optionalType = await plan(goal("fabric/78", { connectivityType: "ShareableCloud" }));
  assert.deepEqual([optionalType.questions, optionalType.runnable], [undefined, true]);
  const reply = requestsConfig.secrets.reply;
  const notice = { [reply.members]: ["password", "key"].map((name) => ({ [reply.ref]: `g1/body:${credential(name)}`, [reply.when]: requestsConfig.secrets.inputs.when.always })), [reply.instruction]: requestsConfig.secrets.inputs.instruction.join(requestsConfig.secrets.guidance.address), [reply.address]: requestsConfig.secrets.guidance.address };
  const choiceRef = `g1/choice:body:${credentials}`;
  const shown = formOf(optionalType, choiceRef);
  assert.deepEqual(rowsOf(shown.branch).map((row) => row.branch), credentialType.branches.map((branch) => branch.value));
  assert.deepEqual([shown.members, shown.opened_by], [members.map((name) => `g1/body:${name}`), `g1/body:${credential("credentialType")}`]);
  assert.deepEqual(optionalType[reply.secret_inputs], notice);
  assert.deepEqual(unopened(await build(goal("fabric/78", { connectivityType: "ShareableCloud" }))), [{ ref: `g1/choice:body:${credentials}`, kind: "choice", selected_by: `body:${credential("credentialType")}`, branches: credentialType.branches.map((branch) => branch.value), members: members.map((name) => `body:${name}`) }]);
  const branched = goal("fabric/78", { connectivityType: "ShareableCloud" });
  branched.answers[`g1/choice:body:${credentials}`] = { branch: "Basic" };
  assert.deepEqual(asked(await plan(branched)), [`g1/body:${credential("username")}`]);
  const basic = await build(goal("fabric/71", { connectivityType: "ShareableCloud", [credential("credentialType")]: "Basic", [credential("username")]: "u-1" }));
  const decided = [credential("key"), credential("tenantId"), credential("servicePrincipalClientId"), credential("values")];
  assert.deepEqual(shownStates(basic, decided), Object.fromEntries(decided.map((name) => [name, undefined])));
  assert.ok(optionalEntries(basic).every((entry) => !decided.includes(entry.ref.slice("g1/body:".length))));
  assert.deepEqual(unopened(basic), []);
  assert.deepEqual(unopened(await build(goal("fabric/72", daily))), []);
  assert.equal((await plan(goal("fabric/72", daily))).optional, undefined);
});

test("while a choice is open, inputs drops the rows its branches list and keeps the discriminator and the members of a scoped choice still undecided", async (t) => {
  const { build } = await setup(t);
  const waiting = await build(goal("fabric/72", start));
  const listed = waiting.questions[0].answer_forms.branch.flatMap((branch) => branch.members);
  assert.ok(listed.includes("body:configuration.interval") && listed.includes("body:configuration.recurrence"));
  assert.ok(inputEntries(waiting).every((entry) => !listed.includes(entry.ref.slice("g1/".length))));
  assert.deepEqual(shownStates(waiting, ["configuration.type", occurrence("dayOfMonth")]), { "configuration.type": "awaiting_choice", [occurrence("dayOfMonth")]: "awaiting_choice" });
});

test("operation_form and operation_describe publish each choice's scope as the value source states it", async (t) => {
  const { form, describe } = await setup(t);
  for (const [id, discriminator] of [["fabric/71", credentialType], ["fabric/72", occurrenceType]]) {
    for (const reply of [expandedForm(await form(id)), expandedForm((await describe(id)).form)]) {
      assert.equal(reply.value_sources.status, "available", id);
      const [outer, inner] = reply.value_sources.choices;
      assert.equal(Object.hasOwn(outer, "scope"), false, id);
      assert.deepEqual(inner.scope, published(discriminator), id);
      assert.equal(inner.applies, "when-present", id);
      assert.equal(Object.hasOwn(reply, "instructions"), false, id);
    }
  }
});

test("a value source whose choice states another scope than its contract is unavailable for that operation: the plan is refused and the form says why", async (t) => {
  const { form, describe, plan, runtime } = await setup(t);
  for (const [id, entry] of Object.entries(disagreeing)) {
    const source = operations[id].source.choices[1];
    const reason = interleave(planningErrors.scope_disagrees.parts, [source.at, stated(source.scope), stated(published(operations[id].contract.body.discriminators[1]))]);
    const values = entry.shape === "connections" ? { connectivityType: "ShareableCloud", [credential("credentialType")]: "Basic" } : { ...monthly, [occurrence("occurrenceType")]: "DayOfMonth" };
    const refused = await refusal(plan(goal(id, values)));
    assert.equal(refused?.code, planningErrors.goal_operation_unplannable.code, `${id}: ${entry.says}`);
    assert.equal(refused.message, interleave(planningErrors.goal_operation_unplannable.parts, [id, reason]), `${id}: ${entry.says}`);
    for (const reply of [await form(id), (await describe(id)).form]) {
      assert.deepEqual(reply.value_sources, { status: "unavailable", code: sourcesConfig.errors.operation.code, reason }, `${id}: ${entry.says}`);
      assert.ok(Array.isArray(reply.instructions), `${id}: ${entry.says}`);
    }
    assert.equal(runtime.sources.operation(id).document.spotultra_id, id.split("/")[1]);
  }
  for (const id of ["fabric/71", "fabric/72"]) assert.equal((await form(id)).value_sources.status, "available", id);
});

test("a value-source file whose choice scope is malformed is refused by the shape, for that operation only", async (t) => {
  const { form, plan, runtime } = await setup(t);
  assert.equal(runtime.sources.status, "degraded");
  assert.deepEqual(runtime.sources.failures.map((failure) => failure.id).sort(), Object.keys(malformed).sort());
  for (const [id, entry] of Object.entries(malformed)) {
    const problem = runtime.sources.failures.find((failure) => failure.id === id).problem;
    assert.equal(problem, interleave(sourcesConfig.errors.operation.shape, [interleave(...entry.violation)]), id);
    assert.deepEqual((await form(id)).value_sources, { status: "unavailable", code: sourcesConfig.errors.operation.code, reason: problem }, id);
    const refused = await refusal(plan(goal(id, {})));
    assert.equal(refused?.code, planningErrors.goal_operation_unplannable.code, id);
    assert.equal(refused.message, interleave(planningErrors.goal_operation_unplannable.parts, [id, problem]), id);
  }
});

test("an uncached plan form reads one verified contract and a changed digest yields the public refusal", async (t) => {
  const { runtime, downloads } = await setup(t);
  const entry = runtime.catalog.list().find((candidate) => candidate.retired === undefined);
  let reads = 0;
  let changed = false;
  const catalog = {
    ...runtime.catalog,
    async readText(path, limit) {
      const text = await runtime.catalog.readText(path, limit);
      if (path !== entry.contract_path) return text;
      reads++;
      return changed ? text + "\n" : text;
    },
  };
  const executor = createCorpusExecutor({ corpus: { catalog, sources: runtime.sources }, downloads_root: downloads, credentials: { acquire: assert.fail } });
  t.after(() => executor.close());
  const planning = () => createPlanningCorpus(catalog, executor, runtime.sources, runtime.planning.kin, async () => true);
  const request = { plane: entry.provider, id: entry.reference_id };
  const fresh = planning();
  const form = await fresh.form(entry.id);
  assert.equal(await fresh.form(entry.id), form);
  assert.equal(reads, 1);
  const publicForm = await executor.form(request);
  assert.equal(publicForm.outcome, "succeeded");
  assert.deepEqual([...form.slot_keys], JSON.parse(publicForm.text).slots.filter((slot) => !slot.server_owned).map((slot) => slot.key));
  changed = true;
  reads = 0;
  const refused = await planning().form(entry.id);
  assert.equal(reads, 1);
  assert.equal(refused.slot_keys.size, 0);
  const result = await executor.resolvedForm(request);
  assert.equal(result.resolved, undefined);
  const publicRefusal = await executor.form(request);
  assert.equal(result.reply.text, publicRefusal.text);
  assert.equal(publicRefusal.code, executionConfig.codes.contract_changed);
});

test("a member that selects a branch, answered with branch, is refused with the choice that takes it, and that choice does take it, for every operation", async (t) => {
  const runtime = await sharedRuntime();
  let selectors = 0;
  for (const id of liveOperations) {
    const { choices = [] } = valueSourceOf(id);
    const plan = (answers) => operationHandlers.operation_plan(runtime, { goal: { operations: [id] }, answers }, signal).then(() => "", (error) => error.message);
    for (const choice of choices.filter((entry) => entry.selected_by?.ownership === "person_owned")) {
      const { member: selector } = choice.selected_by;
      const own = `g1/choice:${choice.at}`;
      const around = choice.scope === undefined ? {} : { [`g1/${choice.scope.member}`]: { value: choice.scope.values[0] } };
      const answer = { branch: choice.branches[0].value };
      const refused = await plan({ ...around, [`g1/${selector}`]: answer });
      assert.ok(refused.includes(`g1/${selector}: this input is answered with value, not with branch.`) && refused.includes(`as ${own}.`), `${id} ${selector}: ${refused}`);
      const taken = await plan({ ...around, [own]: answer });
      assert.ok(!taken.includes(`${own}:`), `${id}: ${taken}`);
      selectors += 1;
    }
  }
  t.diagnostic(String(selectors));
  assert.ok(selectors > 0);
});
