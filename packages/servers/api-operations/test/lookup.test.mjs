import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeCorpusFile as write, writePermissions } from "./support/synthetic-corpus.mjs";
import { createApiOperationsRuntime } from "../dist/src/runtime.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { executionConfig, sourcesConfig } from "@spotultra/server-core";
import { candidateRows, runQuestions, settledRun, writeRows } from "./support/runs.mjs";
import { formOf, inputEntries, planOf, questionOf, rowsOf, stepEntries } from "./support/plan-groups.mjs";
import { offeredNames } from "./support/field-tree.mjs";

const shape = sourcesConfig.shape;
const texts = JSON.parse(await readFile(new URL("../config/planning/texts.json", import.meta.url), "utf8"));
const codes = executionConfig.codes;
const tenant = "11111111-2222-4333-8444-555555555555";
const connection = "aaaaaaaa-0000-4000-8000-000000000001";
const kelly = "bbbbbbbb-0000-4000-8000-000000000002";
const obrien = "bbbbbbbb-0000-4000-8000-000000000003";
const finance = ["cccccccc-0000-4000-8000-000000000004", "cccccccc-0000-4000-8000-000000000005"];
const stated = "dddddddd-0000-4000-8000-000000000006";
const signal = new AbortController().signal;
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, same_record: lines, person: lines, content: lines, basis: "basis",
};
const kinds = ["EntireTenant", "Group", "ServicePrincipal", "ServicePrincipalProfile", "User"];
const uuid = (name, extra = {}) => ({ name, type: "string", format: "uuid", ...extra });
const text = (name, extra = {}) => ({ name, type: "string", ...extra });
const returned = (members) => members.map((member) => ({ ...member, always_present: false }));
const listed = (members) => ({ variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "value", type: "array", always_present: false, items: { type: "object", members: returned(members) } }] }] });

function directory(id, operation, path, members) {
  return {
    document: "operation-contract", plane: "Graph", spotultra_id: id, operation, method: "GET", path, host: "graph.microsoft.com", execution_identity: "delegated_only",
    query_parameters: { members: [text("$filter", { required: false }), text("$select", { required: true, fixed_value: members.map((member) => member.name).join(",") })] },
    response: {
      variants: [{
        status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, pagination: { collection_path: "value", continuation_uri_path: "@odata.nextLink" },
        members: [{ name: "@odata.nextLink", type: "string", always_present: false }, { name: "value", type: "array", always_present: false, items: { type: "object", members: returned(members) } }],
      }],
    },
  };
}

const fabric = (id, operation, method, path, extra) => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: id, operation, method, path, host: "api.fabric.microsoft.com", execution_identity: "delegated_only",
  path_parameters: { members: [...path.matchAll(/\{([^}]+)\}/gu)].map((match) => uuid(match[1], { required: true })) }, ...extra,
});
const assignments = "/v1/connections/{connectionId}/roleAssignments";
const userMembers = [uuid("id"), text("displayName"), text("userPrincipalName"), text("mail")];
const groupMembers = [uuid("id"), text("displayName"), text("mail")];
const contracts = {
  "microsoft-graph/1": directory("1", "Graph_ListUsers", "/v1.0/users", userMembers),
  "microsoft-graph/2": directory("2", "Graph_ListGroups", "/v1.0/groups", groupMembers),
  "fabric/21": fabric("21", "Connections_ListConnectionRoleAssignments", "GET", assignments, { response: listed([uuid("id"), uuid("principal.id"), text("principal.type", { enum_ref: 264 }), text("role", { enum_ref: 291 })]) }),
  "fabric/22": fabric("22", "Connections_AddConnectionRoleAssignment", "POST", assignments, {
    body: {
      required: true, root: { type: "object" }, additional_properties_allowed: false,
      members: [uuid("principal.id", { required: true }), text("principal.type", { required: true, enum_ref: 264 }), text("role", { required: true, enum_ref: 291 })],
      discriminators: [{ path: "principal.type", ownership: "person_owned", branches: kinds.map((value) => ({ value, members: [], required: [] })) }],
      required_wrappers: [{ path: "principal", when: "always" }],
    },
    response: { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: returned([uuid("id")]) }] },
  }),
  "fabric/24": fabric("24", "Connections_DeleteConnectionRoleAssignment", "DELETE", `${assignments}/{connectionRoleAssignmentId}`, { response: { variants: [{ status: 200, lifecycle: { kind: "terminal" } }] } }),
};

const filter = { input: "query_parameters:$filter", between: " eq '", after: "'", escape: [{ text: "'", as: "''" }], join: " and ", basis: "ruling:MF-GRAPH-DIRECTORY" };
const directorySource = (operation, collection, match) => ({
  operation, collection, scope: "tenant", records: "response:value[]", identity: "response:value[].id", name: "response:value[].displayName",
  match_on: match.map((name) => `response:value[].${name}`), paging: { by: "continuation", uri: "response:@odata.nextLink" }, match_filter: filter,
});
const sources = { User: directorySource("microsoft-graph/1", "/v1.0/users", ["displayName", "userPrincipalName", "mail"]), Group: directorySource("microsoft-graph/2", "/v1.0/groups", ["displayName", "mail"]) };
const member = (name, required, kind, extra = {}) => ({ member: name, required, kind, basis: "rule:test", ...(required || kind === "runtime" ? {} : { if_omitted: { documented: false, basis: "rule:test" } }), ...extra });
const directoryList = (match) => [{ records: "response:value[]", scope: "tenant", paging: { by: "continuation", uri: "response:@odata.nextLink" }, show: ["response:value[].displayName"], conditions: match.map((name) => ({ member: `response:value[].${name}`, compare: "value", applied: "after-reading" })) }];
const directoryMembers = (select) => [member("query_parameters:$filter", false, "option"), member("query_parameters:$select", true, "fixed_values", { source: { fixed_value: select } })];
const valueSources = {
  "microsoft-graph/1": { lists: directoryList(["displayName", "userPrincipalName", "mail"]), members: directoryMembers("id,displayName,userPrincipalName,mail") },
  "microsoft-graph/2": { lists: directoryList(["displayName", "mail"]), members: directoryMembers("id,displayName,mail") },
  "fabric/21": {
    lists: [{
      records: "response:value[]", scope: "caller", paging: { by: "none" }, show: ["response:value[].id"],
      conditions: [
        { member: "response:value[].principal.id", compare: "identity", resource: { gap: "external:microsoft-entra", lookup: { by: "response:value[].principal.type", sources }, basis: "ruling:R-PRINCIPAL" }, applied: "after-reading" },
        { member: "response:value[].principal.type", compare: "fixed_values", enum_ref: 264, applied: "after-reading" },
        { member: "response:value[].role", compare: "fixed_values", enum_ref: 291, applied: "after-reading" },
      ],
    }],
    members: [member("path_parameters:connectionId", true, "person")],
  },
  "fabric/22": {
    choices: [{ at: "body:principal", choose: "exactly_one", applies: "always", selected_by: { member: "body:principal.type", ownership: "person_owned" }, branches: kinds.map((value) => ({ value, members: [], required: [] })), basis: "contract:discriminators" }],
    members: [
      member("path_parameters:connectionId", true, "person"),
      member("body:principal.id", true, "gap", { gap: "external:microsoft-entra", lookup: { by: "body:principal.type", sources }, sign_in_name: { for: "User", operations: ["fabric/21"], basis: "ruling:SN-TEST" }, basis: "ruling:R-PRINCIPAL" }),
      member("body:principal.type", true, "fixed_values", { source: { enum_ref: 264 } }),
      member("body:role", true, "fixed_values", { source: { enum_ref: 291 } }),
    ],
  },
  "fabric/24": {
    members: [
      member("path_parameters:connectionId", true, "person"),
      member("path_parameters:connectionRoleAssignmentId", true, "identity", {
        source: {
          operation: "fabric/21", collection: assignments, scope: "caller", records: "response:value[]", identity: "response:value[].id", name: null, match_on: ["response:value[].role"], paging: { by: "none" },
          context: [{ input: "path_parameters:connectionId", from: "path_parameters:connectionId" }],
        },
      }),
    ],
  },
};
const scopes = { "microsoft-graph/1": ["User.ReadBasic.All", "User.Read.All"], "microsoft-graph/2": ["GroupMember.Read.All", "Group.Read.All"] };

function matching(records, expression) {
  const tests = expression.split(" and ").map((part) => /^(\w+) eq '(.*)'$/u.exec(part)).map((found) => [found[1], found[2].replaceAll("''", "'").toLowerCase()]);
  return records.filter((record) => tests.every(([name, value]) => String(record[name] ?? "").toLowerCase() === value));
}

async function setup(t, granted) {
  const root = await mkdtemp(join(tmpdir(), "lookup-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "lookup-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  const ids = {};
  for (const [key, document] of Object.entries(contracts)) {
    const [plane, id] = key.split("/");
    (ids[plane] ??= {})[id] = { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" };
    await write(root, `${key}/operation-contract/operation-contract.json`, document);
    await write(root, `${key}/operation-contract/operation-contract-value-source.json`, { document: shape.documents.operation, plane: document.plane, spotultra_id: id, rules: "value-source-rules.json", ...valueSources[key] });
    await write(root, `${key}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: document.plane, spotultra_id: id, members: [] });
    await write(root, `${key}/what-it-does.md`, `---\ncapability: access/principals/${document.operation.toLowerCase()}\npath: ${document.path}\n---\n\n## What it does\n\n${document.operation}.\n`);
    await write(root, `${key}/search-terms.md`, `## Search terms\n\n1. ${document.operation}\n`);
  }
  await writePermissions(root, contracts, scopes);
  await write(root, "index.json", { ids });
  await copyServiceDiagnostics(root);
  await write(root, sourcesConfig.layout.rules_file, rules);
  await write(root, "enum/264/enum.json", { id: 264, type: "string", closed: false, values: kinds });
  await write(root, "enum/291/enum.json", { id: 291, type: "string", closed: false, values: ["Owner", "User", "UserWithReshare"] });
  const state = {
    account: "tester", granted, directory: [], sent: [], deleted: [],
    users: [{ id: kelly, displayName: "Kelly Jones", userPrincipalName: "kelly@example.com", mail: "kelly@example.com" }, { id: obrien, displayName: "Pat O'Brien", userPrincipalName: "pat@example.com", mail: "pat@example.com" }],
    groups: finance.map((id, index) => ({ id, displayName: "Finance Analysts", mail: `finance${index}@example.com` })),
    assignments: [{ id: "eeeeeeee-0000-4000-8000-000000000007", principal: { id: kelly, type: "User" }, role: "Owner" }, { id: "eeeeeeee-0000-4000-8000-000000000008", principal: { id: finance[0], type: "Group" }, role: "User" }],
  };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const runtime = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, invocation: async () => ({ tenant_id: tenant, account_id: state.account }),
    credentials: { acquire: async () => "test-token", optional: async () => state.granted },
    fetch: async (address, init) => {
      const url = new URL(String(address));
      if (url.hostname === "graph.microsoft.com") {
        state.directory.push({ path: url.pathname, filter: url.searchParams.get("$filter"), select: url.searchParams.get("$select") });
        return json({ value: matching(url.pathname.endsWith("/users") ? state.users : state.groups, url.searchParams.get("$filter")) });
      }
      if (init.method === "GET") return json({ value: state.assignments });
      if (init.method === "DELETE") { state.deleted.push(url.pathname.split("/").at(-1)); return new Response(null, { status: 200 }); }
      state.sent.push(JSON.parse(typeof init.body === "string" ? init.body : Buffer.from(init.body).toString("utf8")));
      return json({ id: "ffffffff-0000-4000-8000-000000000009" }, 201);
    },
  });
  t.after(() => runtime.close());
  const plan = (request) => operationHandlers.operation_plan(runtime, request, signal);
  const run = (request) => settledRun(runtime, request, signal);
  return { runtime, state, plan, run };
}

const grant = (answers = {}) => ({
  goal: { operations: ["fabric/22"] },
  answers: { "g1/path_parameters:connectionId": { value: connection }, "g1/body:role": { value: "Owner" }, ...answers },
});
const asKind = (kind, principal) => ({ "g1/body:principal.type": { value: kind }, ...(principal === undefined ? {} : { "g1/body:principal.id": principal }) });
const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };
const both = ["User.ReadBasic.All", "GroupMember.Read.All"];
const question = (plan, ref) => questionOf(plan, ref);
const input = async (runtime, request, ref) => inputEntries(await planOf(runtime, request)).find((entry) => entry.ref === ref);

test("with the lookup chosen, a principal's ID waits for its type and only the type is asked", async (t) => {
  const { plan, runtime } = await setup(t, both);
  const made = await plan(grant());
  assert.deepEqual(rowsOf(made.questions).map((entry) => entry.ref), ["g1/choice:body:principal"]);
  assert.equal((await input(runtime, grant(), "g1/body:principal.id")).state, "awaiting_choice");
});

test("rows a choice question does not list stay in inputs while the choice is open: the discriminator and an ID waiting on its kind", async (t) => {
  const { plan, runtime } = await setup(t, both);
  const made = await plan(grant());
  const branches = rowsOf(formOf(made, "g1/choice:body:principal").branch);
  assert.ok(branches.length > 0 && branches.every((branch) => branch.members.length === 0));
  const states = [];
  for (const ref of ["g1/body:principal.type", "g1/body:principal.id"]) states.push((await input(runtime, grant(), ref))?.state);
  assert.deepEqual(states, ["awaiting_choice", "awaiting_choice"]);
});

test("with the lookup chosen, the question for a user's ID offers a match on sign-in name, mail and display name, or the stated ID", async (t) => {
  const { plan, runtime } = await setup(t, both);
  const made = await plan(grant(asKind("User")));
  const asked = question(made, "g1/body:principal.id");
  assert.deepEqual(asked.form, { match: ["displayName", "userPrincipalName", "mail"], value: true });
  assert.equal(asked.ask, undefined);
  const internal = (await planOf(runtime, grant(asKind("User")))).questions.find((entry) => entry.ref === "g1/body:principal.id");
  assert.equal(internal.answer_forms.gap, "external:microsoft-entra");
  assert.equal(internal.ask, [texts.lookup_ask[0], "User", texts.lookup_ask[1], "principal.id of Connections_AddConnectionRoleAssignment", texts.lookup_ask[2], "/v1.0/users (microsoft-graph/1)", texts.lookup_ask[3]].join(""));
  assert.deepEqual(question(await plan(grant(asKind("Group"))), "g1/body:principal.id").form.match, ["displayName", "mail"]);
});

test("with the lookup chosen, a sign-in name resolves the object ID through the user list, sent as that list's own filter", async (t) => {
  const { plan, run, state, runtime } = await setup(t, both);
  const request = grant(asKind("User", { match: { userPrincipalName: "kelly@example.com" } }));
  const made = await plan(request);
  assert.deepEqual([made.questions, made.blocked], [undefined, undefined]);
  assert.equal(made.runnable, true);
  assert.deepEqual(stepEntries(await planOf(runtime, request)).map((step) => [step.step, step.operation, step.role]), [["g1/body:principal.id", "microsoft-graph/1", "lookup"], ["g1", "fabric/22", "goal"]]);
  assert.equal((await input(runtime, request, "g1/body:principal.id/query_parameters:$filter")).binding.value, "userPrincipalName eq 'kelly@example.com'");
  const pending = await run({ ...request });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(state.directory, [{ path: "/v1.0/users", filter: "userPrincipalName eq 'kelly@example.com'", select: "id,displayName,userPrincipalName,mail" }]);
  assert.equal(state.sent.length, 0);
  const done = await run({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(state.sent, [{ principal: { id: kelly, type: "User" }, role: "Owner" }]);
});

test("a single quote in a name is doubled in the filter, and the record is still matched by the name the person gave", async (t) => {
  const { plan, run, state } = await setup(t, both);
  const request = grant(asKind("User", { match: { displayName: "Pat O'Brien" } }));
  await plan(request);
  const pending = await run({ ...request });
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(state.directory[0].filter, "displayName eq 'Pat O''Brien'");
  assert.equal(writeRows(pending)[0].body.principal.id, obrien);
});

test("several groups with one name stop the run with the candidates, and nothing is sent", async (t) => {
  const { plan, run, state } = await setup(t, both);
  const request = grant(asKind("Group", { match: { displayName: "Finance Analysts" } }));
  const made = await plan(request);
  assert.equal(made.runnable, true);
  const asked = await run({ ...request });
  assert.equal(asked.status, "needs_answer");
  assert.deepEqual(runQuestions(asked).map((entry) => entry.ref), ["g1/body:principal.id"]);
  assert.equal(asked.error.code, "several_matches");
  assert.deepEqual(candidateRows(asked, "g1/body:principal.id").map((candidate) => candidate.name), ["Finance Analysts", "Finance Analysts"]);
  assert.deepEqual(state.directory, [{ path: "/v1.0/groups", filter: "displayName eq 'Finance Analysts'", select: "id,displayName,mail" }]);
  assert.equal(state.sent.length, 0);
});

test("a name no principal carries stops the run and nothing is sent", async (t) => {
  const { plan, run, state } = await setup(t, both);
  const request = grant(asKind("User", { match: { mail: "nobody@example.com" } }));
  request.answers["g1/body:principal.id"] = { match: { mail: "nobody@example.com" } };
  await plan(request);
  const asked = await run({ ...request });
  assert.equal(asked.status, "needs_answer");
  assert.deepEqual(state.directory.map((entry) => entry.filter), ["mail eq 'nobody@example.com'"]);
  assert.equal(state.sent.length, 0);
});

test("with the lookup chosen, an object ID the person states is used as stated and the directory is not read", async (t) => {
  const { plan, run, state, runtime } = await setup(t, both);
  const request = grant(asKind("User", { value: stated }));
  const made = await plan(request);
  assert.equal(made.runnable, true);
  assert.deepEqual(stepEntries(await planOf(runtime, request)).map((step) => step.operation), ["fabric/22"]);
  const pending = await run({ ...request });
  await run({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual(state.sent, [{ principal: { id: stated, type: "User" }, role: "Owner" }]);
  assert.deepEqual(state.directory, []);
});

test("a kind with no directory list keeps the plain gap question and refuses a name", async (t) => {
  const { plan } = await setup(t, both);
  const asked = question(await plan(grant(asKind("EntireTenant"))), "g1/body:principal.id");
  assert.equal(asked.ask, [texts.gap_external_ask[0], "principal.id of Connections_AddConnectionRoleAssignment", texts.gap_external_ask[1], "external:microsoft-entra", texts.gap_external_ask[2]].join(""));
  assert.equal(asked.form.match, undefined);
  const refused = await refusal(plan(grant(asKind("EntireTenant", { match: { displayName: "Finance Analysts" } }))));
  assert.equal(refused.code, "answer_form_invalid");
  assert.match(refused.message, /no directory list holds a EntireTenant; a name is looked up only for: User, Group/u);
});

test("a name given before the kind of principal is refused with the input to answer first", async (t) => {
  const { plan } = await setup(t, both);
  const refused = await refusal(plan(grant({ "g1/body:principal.id": { match: { userPrincipalName: "kelly@example.com" } } })));
  assert.equal(refused.code, "answer_form_invalid");
  assert.match(refused.message, /Answer first: principal\.type of Connections_AddConnectionRoleAssignment/u);
});

test("with the lookup declined, the question names the operation that takes a sign-in name for a user, and leaves that way out for a group", async (t) => {
  const { plan } = await setup(t, undefined);
  const made = await plan(grant(asKind("User")));
  const asked = question(made, "g1/body:principal.id");
  assert.equal(asked.ask, [texts.gap_lookup_off_by_name[0], "principal.id of Connections_AddConnectionRoleAssignment", texts.gap_lookup_off_by_name[1], "User", texts.gap_lookup_off_by_name[2], "fabric/21 (Connections_ListConnectionRoleAssignments)", texts.gap_lookup_off_by_name[3]].join(""));
  assert.match(asked.ask, /directory lookup is not enabled/u);
  assert.match(asked.ask, /There are three ways forward/u);
  assert.match(asked.ask, /object ID exactly as the person states it/u);
  assert.match(asked.ask, /plan this operation instead, which makes the same change and takes that name: fabric\/21 \(Connections_ListConnectionRoleAssignments\)/u);
  assert.match(asked.ask, /enable the directory lookup in setup/u);
  const group = question(await plan(grant(asKind("Group"))), "g1/body:principal.id");
  assert.equal(group.ask, [texts.gap_lookup_off[0], "principal.id of Connections_AddConnectionRoleAssignment", texts.gap_lookup_off[1], "Group", texts.gap_lookup_off[2]].join(""));
  assert.match(group.ask, /There are two ways forward/u);
  assert.doesNotMatch(group.ask, /sign-in name/u);
  assert.equal(asked.form.match, undefined);
  assert.equal(asked.form.value, true);
  assert.equal(made.blocked, undefined);
});

test("with the lookup declined, a name is refused with the same ways forward and a stated ID runs without the directory", async (t) => {
  const { plan, run, state } = await setup(t, undefined);
  const refused = await refusal(plan(grant(asKind("User", { match: { userPrincipalName: "kelly@example.com" } }))));
  assert.equal(refused.code, "answer_form_invalid");
  assert.match(refused.message, /for a User: the directory lookup is not enabled for that kind of principal\. There are three ways forward/u);
  assert.match(refused.message, /plan this operation instead, which makes the same change and takes that name: fabric\/21/u);
  assert.match(refused.message, /enable the directory lookup in setup/u);
  const group = await refusal(plan(grant(asKind("Group", { match: { displayName: "Finance Analysts" } }))));
  assert.match(group.message, /for a Group: the directory lookup is not enabled for that kind of principal\. There are two ways forward/u);
  const request = grant(asKind("User", { value: stated }));
  const made = await plan(request);
  assert.equal(made.runnable, true);
  const pending = await run({ ...request });
  const done = await run({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(state.sent, [{ principal: { id: stated, type: "User" }, role: "Owner" }]);
  assert.deepEqual(state.directory, []);
});

test("the lookup is enabled kind by kind: a user permission alone leaves groups to the stated ID", async (t) => {
  const { plan } = await setup(t, ["https://graph.microsoft.com/User.ReadBasic.All"]);
  assert.deepEqual(question(await plan(grant(asKind("User"))), "g1/body:principal.id").form.match, ["displayName", "userPrincipalName", "mail"]);
  const group = question(await plan(grant(asKind("Group"))), "g1/body:principal.id");
  assert.equal(group.form.match, undefined);
  assert.match(group.ask, /directory lookup is not enabled/u);
});

test("a directory list is not called while its sign-in is not enabled", async (t) => {
  const { runtime, state } = await setup(t, undefined);
  const reply = await operationHandlers.operation_call(runtime, { id: "microsoft-graph/1", input: {} }, signal);
  assert.equal(reply.error.code, codes.optional_sign_in_not_enabled);
  assert.deepEqual(state.directory, []);
});

const revoke = (where) => ({
  goal: { operations: ["fabric/24"] },
  answers: { "g1/path_parameters:connectionId": { value: connection }, "g1/path_parameters:connectionRoleAssignmentId": { set: { where } } },
});

test("with the lookup chosen, a set condition on a principal's ID takes a name once the type condition says which list", async (t) => {
  const { plan, run, state, runtime } = await setup(t, both);
  const request = revoke({ "principal.id": { match: { userPrincipalName: "kelly@example.com" } }, "principal.type": "User" });
  const made = await plan(request);
  assert.deepEqual([made.questions, made.blocked], [undefined, undefined]);
  assert.ok(stepEntries(await planOf(runtime, request)).some((step) => step.operation === "microsoft-graph/1" && step.role === "condition"));
  const pending = await run({ ...request });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(state.directory.map((entry) => entry.filter), ["userPrincipalName eq 'kelly@example.com'"]);
  await run({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual(state.deleted, [state.assignments[0].id]);
});

test("a name in a condition without the type condition, or with the lookup declined, is refused; a stated ID is still taken", async (t) => {
  const chosen = await setup(t, both);
  const untyped = await refusal(chosen.plan(revoke({ "principal.id": { match: { userPrincipalName: "kelly@example.com" } } })));
  assert.equal(untyped.code, "answer_form_invalid");
  assert.match(untyped.message, /state the condition principal\.type in the same where with one of: User, Group/u);
  const declined = await setup(t, undefined);
  const off = await refusal(declined.plan(revoke({ "principal.id": { match: { userPrincipalName: "kelly@example.com" } }, "principal.type": "User" })));
  assert.equal(off.code, "answer_form_invalid");
  assert.match(off.message, /the directory lookup is not enabled for the kind User so a principal of that kind cannot be named here/u);
  const request = { ...revoke({ "principal.id": kelly }), goal: { operations: ["fabric/24"] } };
  const made = await declined.plan(request);
  assert.equal(made.runnable, true);
  const pending = await declined.run({ ...request });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(declined.state.directory, []);
});

test("the conditions offered for a set show the lookup only for the kinds that are enabled", async (t) => {
  const offered = async (granted) => {
    const { plan } = await setup(t, granted);
    const made = await plan({ goal: { operations: ["fabric/24"] }, answers: { "g1/path_parameters:connectionId": { value: connection } }, lists: true });
    return rowsOf(made.lists[formOf(made, "g1/path_parameters:connectionRoleAssignmentId").set].conditions, "member").find((entry) => entry.member === "principal.id");
  };
  assert.deepEqual((await offered(["User.ReadBasic.All"])).lookup, { by: "principal.type", match: { User: ["displayName", "userPrincipalName", "mail"] } });
  const off = await offered(undefined);
  assert.equal(off.lookup, undefined);
  assert.deepEqual([off.compare, off.gap], ["identity", undefined]);
});

test("a name given as the principal's ID is refused when the plan is made, with the ways forward for that kind", async (t) => {
  const off = await setup(t, undefined);
  const named = { value: "C11 Finance Analysts" };
  const refused = await refusal(off.plan(grant(asKind("Group", named))));
  assert.equal(refused.code, "answer_form_invalid");
  assert.match(refused.message, /the value "C11 Finance Analysts" cannot be sent for this input: it is not in the format the input takes \(uuid\)\./u);
  assert.match(refused.message, /directory lookup is not enabled for that kind of principal\. There are two ways forward/u);
  const on = await setup(t, both);
  const enabled = await refusal(on.plan(grant(asKind("Group", named))));
  assert.match(enabled.message, /it is not in the format the input takes \(uuid\)\. To name the principal instead of giving its ID, answer with match on one of the names under members/u);
  assert.deepEqual(offeredNames(enabled), ["displayName", "mail"]);
});
