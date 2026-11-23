import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { bodyOf, contractOf, dataFolder, errors, guid, json, project, projectAnswers, projectWork, readJson, server, tenant, writeJson } from "./support/harness.mjs";

const workspace = guid(10);
const model = guid(20);
const group = () => json(bodyOf("fabric/113", 200, { id: workspace, displayName: "Sales", type: "Workspace" }));
const unreadStatus = (id) => [203, 206, 207, 208, 226].find((status) => !contractOf(id).response.variants.some((variant) => variant.status === status));
const appliedUnread = (id) => json(undefined, unreadStatus(id));
const unreadReply = (id) => ({ code: "response_contract_violation", http_status: unreadStatus(id), diagnostic: { path: "response", constraint: "declared_response_status", expected: "operation_contract", actual: "undeclared", observed: unreadStatus(id) } });
const binding = (number) => ({ connection_id: guid(number), connectivity_type: "ShareableCloud", type: "SQL", path: `server${number};db` });
const listed = (...numbers) => () => json(bodyOf("fabric/353", 200, { value: numbers.map((number) => ({ id: guid(number), connectivityType: "ShareableCloud", connectionDetails: { type: "SQL", path: `server${number};db` } })) }));
const refresh = (id, status, requestId) => ({ id, status, requestId, refreshType: "ViaApi", startTime: "2026-01-01T10:00:00Z" });

async function entryOf(data, subject, step) {
  return (await readJson(join(projectAnswers(data, subject), "outcome.json"))).steps[String(step)];
}

async function bindRequest(data, subject, step, numbers) {
  await writeJson(join(projectWork(data, subject), "request", `${String(step).padStart(3, "0")}-bind_connections.json`), { bindings: numbers.map(binding) });
}

function unreadEnd(done, id) {
  assert.deepEqual(done.unread_reply, unreadReply(id));
  if (done.error !== undefined) assert.ok(done.error.message.startsWith(errors.checked.reply_unread), done.error.message);
}

test("a binding the tenant answers with a success status and an unread reply is checked at once in the item's connections, and the step is completed with the check's file and values and the reply's diagnostic", async (t) => {
  let sent = 0;
  const fake = tenant({ "fabric/585": () => sent++ === 0 ? json(undefined, 200) : appliedUnread("fabric/585"), "fabric/353": listed(1, 2) });
  const data = await dataFolder(t);
  const subject = project();
  await bindRequest(data, subject, 2, [1, 2]);
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: model, step: 2 };
  const done = await settle(await call("bind_connections", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.equal(done.error, undefined);
  unreadEnd(done, "fabric/585");
  assert.deepEqual(done.values.bound, [binding(1), binding(2)]);
  const root = projectAnswers(data, subject);
  assert.deepEqual(done.files, [join(root, "run", "002", "data-sources", "bindings.json")]);
  assert.deepEqual((await readJson(join(root, model, "data-sources", "bindings.json"))).answer, { bindings: [binding(1), binding(2)] });
  assert.equal(fake.of("fabric/585").length, 2);
  assert.deepEqual(fake.of("fabric/353").map((made) => made.path), [`/v1/workspaces/${workspace}/items/${model}/connections`]);
  const entry = await entryOf(data, subject, 2);
  assert.equal(entry.status, "completed");
  assert.deepEqual(entry.unread_reply, done.unread_reply);
});

test("a binding with an unread reply whose check does not find every binding is change_not_made with the bindings found, and the rest are never sent", async (t) => {
  let sent = 0;
  const fake = tenant({ "fabric/585": () => sent++ === 0 ? json(undefined, 200) : appliedUnread("fabric/585"), "fabric/353": listed(1) });
  const data = await dataFolder(t);
  const subject = project();
  await bindRequest(data, subject, 1, [1, 2, 3]);
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: model, step: 1 };
  const done = await settle(await call("bind_connections", args), args);
  assert.equal(done.status, "failed", JSON.stringify(done));
  assert.equal(done.error.code, errors.change_not_made.code);
  unreadEnd(done, "fabric/585");
  assert.deepEqual(done.values.bound, [binding(1)]);
  assert.deepEqual(done.files, []);
  assert.equal(fake.of("fabric/585").length, 2);
});

test("a binding with an unread reply that the check cannot see yet is uncertain, never change_not_made, when every binding was sent", async (t) => {
  let sent = 0;
  const fake = tenant({ "fabric/585": () => sent++ === 0 ? json(undefined, 200) : appliedUnread("fabric/585"), "fabric/353": listed(1) });
  const data = await dataFolder(t);
  const subject = project();
  await bindRequest(data, subject, 1, [1, 2]);
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: model, step: 1 };
  const done = await settle(await call("bind_connections", args), args);
  assert.equal(done.status, "uncertain", JSON.stringify(done));
  assert.equal(done.error.code, errors.work_interrupted.code);
  unreadEnd(done, "fabric/585");
  assert.deepEqual(done.values.bound, [binding(1)]);
  assert.equal(done.handle.sent, 2);
  assert.equal(fake.of("fabric/585").length, 2);
});

test("the interruption path is unchanged: a refresh the history does not show and a binding the connections do not list are change_not_made", async (t) => {
  const fake = tenant({ "fabric/113": group, "power-bi/183": () => json(bodyOf("power-bi/183", 200, { value: [refresh(5, "Completed", "old")] })), "fabric/353": listed(1) });
  const data = await dataFolder(t);
  const subject = project();
  await bindRequest(data, subject, 2, [1, 2]);
  const running = (tool, status_tool, handle) => ({ tool, status: "running", files: [], values: {}, handle: { workspace, item: model, ...handle }, status_tool, wait_seconds: 10 });
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "run-1", steps: { 1: running("refresh_model", "refresh_status", { last_refresh_id: 5 }), 2: running("bind_connections", "bind_status", { sent: 2 }) } });
  const { call } = await server(t, fake, data);
  const refreshed = await call("refresh_status", { subject, run_id: "run-1", step: 1 });
  const bound = await call("bind_status", { subject, run_id: "run-1", step: 2 });
  for (const done of [refreshed, bound]) {
    assert.equal(done.status, "failed", JSON.stringify(done));
    assert.equal(done.error.code, errors.change_not_made.code);
    assert.ok(done.error.message.startsWith(errors.checked.interrupted), done.error.message);
    assert.equal(done.unread_reply, undefined);
  }
  assert.deepEqual(bound.values.bound, [binding(1)]);
  assert.equal(fake.of("power-bi/184").length, 0);
  assert.equal(fake.of("fabric/585").length, 0);
});

test("a refresh start with an unread reply that the history does not show yet is looked for as a refresh under way, running with its status tool, until it appears", async (t) => {
  let started = false;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const after = [];
  const fake = tenant({
    "fabric/113": group,
    "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "M" })),
    "power-bi/183": async () => {
      if (!started) return json(bodyOf("power-bi/183", 200, { value: [refresh(5, "Completed", "old")] }));
      after.push(after.length);
      if (after.length === 1) return json(bodyOf("power-bi/183", 200, { value: [refresh(5, "Completed", "old")] }));
      await gate;
      return json(bodyOf("power-bi/183", 200, { value: [refresh(6, "Completed", "req-9"), refresh(5, "Completed", "old")] }));
    },
    "power-bi/184": () => { started = true; return appliedUnread("power-bi/184"); },
  });
  const data = await dataFolder(t);
  const subject = project();
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: model };
  const first = await call("refresh_model", args);
  while (after.length < 2) await new Promise((resolve) => setTimeout(resolve, 50));
  const waiting = await call("refresh_status", { subject, run_id: first.run_id, step: first.step });
  assert.equal(waiting.status, "running", JSON.stringify(waiting));
  assert.deepEqual([waiting.status_tool, waiting.wait_seconds], ["refresh_status", 10]);
  assert.deepEqual(waiting.unread_reply, unreadReply("power-bi/184"));
  release();
  const done = await settle(waiting, args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.equal(done.error, undefined);
  unreadEnd(done, "power-bi/184");
  assert.deepEqual(done.values, { status: "Completed" });
  assert.deepEqual(done.files, [join(projectAnswers(data, subject), "run", "001", "refresh", "runs", "6.json")]);
  assert.equal(fake.of("power-bi/184").length, 1);
});

test("a delete with an unread reply is completed when the check finds the model gone, and change_not_made when the model is still there", async (t) => {
  for (const [answer, expected] of [[() => json({ error: { code: "PowerBIEntityNotFound", message: "gone" } }, 404), "completed"], [() => json(bodyOf("power-bi/164", 200, { id: model, name: "M" })), "failed"]]) {
    const fake = tenant({ "fabric/113": group, "power-bi/163": () => appliedUnread("power-bi/163"), "power-bi/164": answer });
    const data = await dataFolder(t);
    const subject = project();
    const { call, settle } = await server(t, fake, data);
    const args = { subject, workspace, item: model, step: 4 };
    const done = await settle(await call("delete_model", args), args);
    assert.equal(done.status, expected, JSON.stringify(done));
    unreadEnd(done, "power-bi/163");
    if (expected === "failed") assert.equal(done.error.code, errors.change_not_made.code);
    else assert.equal(done.error, undefined);
    assert.equal(fake.of("power-bi/163").length, 1);
    assert.equal(fake.of("power-bi/164").length, 1);
    assert.deepEqual((await entryOf(data, subject, 4)).unread_reply, done.unread_reply);
  }
});

test("a deploy with an unread reply and no operation id cannot be checked, so it is uncertain with work_interrupted and the reply's diagnostic, and nothing else is sent", async (t) => {
  const fake = tenant({ "fabric/581": () => appliedUnread("fabric/581") });
  const data = await dataFolder(t);
  const subject = project();
  const work = projectWork(data, subject);
  await writeJson(join(work, "payload", "model", "definition.pbism"), { version: "4.0" });
  await writeJson(join(work, "request", "001-deploy_item.json"), { display_name: "Sales model", payload: "model" });
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, type: "SemanticModel", step: 1 };
  const done = await settle(await call("deploy_item", args), args);
  assert.equal(done.status, "uncertain", JSON.stringify(done));
  assert.equal(done.error.code, errors.work_interrupted.code);
  unreadEnd(done, "fabric/581");
  assert.equal(done.handle.operation_id, undefined);
  assert.deepEqual(done.files, []);
  assert.deepEqual(fake.calls.map((made) => made.id), ["fabric/581"]);
  assert.equal((await entryOf(data, subject, 1)).status, "uncertain");
});

test("a deploy whose long-running operation succeeded but whose result breaks its contract is checked at once in the operation's state and result, and completed with the new GUID", async (t) => {
  const operation = "0b2c1f3e-1111-4222-8333-444455556666";
  let results = 0;
  const fake = tenant({
    "fabric/581": () => json(undefined, 202, { location: `https://api.fabric.microsoft.com/v1/operations/${operation}`, "x-ms-operation-id": operation, "retry-after": "1" }),
    "fabric/91": () => json(bodyOf("fabric/91", 200, { status: "Succeeded" })),
    "fabric/92": () => results++ === 0 ? json({ id: 5 }) : json(bodyOf("fabric/92", 200, { id: model, type: "SemanticModel", displayName: "Sales model", workspaceId: workspace })),
  });
  const data = await dataFolder(t);
  const subject = project();
  const work = projectWork(data, subject);
  await writeJson(join(work, "payload", "model", "definition.pbism"), { version: "4.0" });
  await writeJson(join(work, "request", "001-deploy_item.json"), { display_name: "Sales model", payload: "model" });
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, type: "SemanticModel", step: 1 };
  const done = await settle(await call("deploy_item", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.equal(done.error, undefined);
  assert.deepEqual(done.values, { item_id: model, created: true });
  assert.equal(done.handle.operation_id, operation);
  assert.deepEqual([done.unread_reply.code, done.unread_reply.http_status, done.unread_reply.diagnostic.constraint], ["response_contract_violation", 200, "declared_response_shape"]);
  const root = projectAnswers(data, subject);
  assert.deepEqual(done.files, [join(root, "run", "001", "deploy", "status.json")]);
  assert.deepEqual((await readJson(join(root, model, "deploy", "status.json"))).answer, { item_id: model, type: "SemanticModel", created: true });
  assert.equal(fake.of("fabric/581").length, 1);
  assert.equal(fake.of("fabric/91").length, 2);
  assert.equal(fake.of("fabric/92").length, 2);
  assert.deepEqual((await entryOf(data, subject, 1)).unread_reply, done.unread_reply);
});

test("a schedule change with an unread reply is completed when the check reads back the schedule that was sent, with its file", async (t) => {
  const schedule = { days: ["Monday"], times: ["06:30"], enabled: true, localTimeZoneId: "UTC", notifyOption: "NoNotification" };
  const fake = tenant({ "fabric/113": group, "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "M", isRefreshable: true })), "power-bi/182": () => appliedUnread("power-bi/182"), "power-bi/181": () => json(bodyOf("power-bi/181", 200, schedule)) });
  const data = await dataFolder(t);
  const subject = project();
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: model, timezone: "UTC", days: ["Monday"] };
  const done = await settle(await call("configure_refresh_schedule", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  unreadEnd(done, "power-bi/182");
  const root = projectAnswers(data, subject);
  assert.deepEqual(done.files, [join(root, "run", "001", "refresh", "schedule.json")]);
  assert.deepEqual((await readJson(join(root, model, "refresh", "schedule.json"))).answer, schedule);
  assert.equal(fake.of("power-bi/182").length, 1);
  assert.equal(fake.of("power-bi/181").length, 1);
});

test("a refresh start with an unread reply is checked in the history, and a refresh the check finds under way is waited for in the same work", async (t) => {
  let started = false;
  let checks = 0;
  const fake = tenant({
    "fabric/113": group,
    "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "M" })),
    "power-bi/183": () => json(bodyOf("power-bi/183", 200, { value: started ? [refresh(6, checks++ === 0 ? "Unknown" : "Completed", "req-9"), refresh(5, "Completed", "old")] : [refresh(5, "Completed", "old")] })),
    "power-bi/184": () => { started = true; return appliedUnread("power-bi/184"); },
  });
  const data = await dataFolder(t);
  const subject = project();
  const { call, settle } = await server(t, fake, data);
  const args = { subject, workspace, item: model };
  const done = await settle(await call("refresh_model", args), args);
  assert.equal(done.status, "completed", JSON.stringify(done));
  unreadEnd(done, "power-bi/184");
  assert.deepEqual(done.values, { status: "Completed" });
  assert.equal(done.handle.last_refresh_id, 5);
  const root = projectAnswers(data, subject);
  assert.deepEqual(done.files, [join(root, "run", "001", "refresh", "runs", "6.json")]);
  assert.equal((await readJson(join(root, model, "refresh", "runs", "6.json"))).answer.status, "Completed");
  assert.equal(fake.of("power-bi/184").length, 1);
  assert.equal(fake.of("power-bi/183").length, 3);
});

for (const [name, answer, expected] of [["a success", () => json(undefined, 200), "completed"], ["a refusal", () => json({ error: { code: "InvalidRequest", message: "not allowed" } }, 400), "failed"]]) {
  test(`${name} of a delete or a binding settles as before, with no check in the tenant and no unread_reply`, async (t) => {
    const fake = tenant({ "fabric/113": group, "power-bi/163": answer, "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "M" })), "fabric/585": answer, "fabric/353": listed(1) });
    const data = await dataFolder(t);
    const subject = project();
    await bindRequest(data, subject, 2, [1]);
    const { call, settle } = await server(t, fake, data);
    const removed = await settle(await call("delete_model", { subject, workspace, item: model, step: 1 }), { subject });
    const bound = await settle(await call("bind_connections", { subject, workspace, item: model, run_id: removed.run_id, step: 2 }), { subject });
    for (const done of [removed, bound]) {
      assert.equal(done.status, expected, JSON.stringify(done));
      assert.equal(done.unread_reply, undefined);
      if (expected === "failed") assert.equal(done.error.code, errors.operation_failed.code);
    }
    assert.equal(fake.of("power-bi/164").length, 0);
    assert.equal(fake.of("fabric/353").length, 0);
    const recorded = await readJson(join(projectAnswers(data, subject), "outcome.json"));
    assert.deepEqual(Object.values(recorded.steps).map((entry) => [entry.tool, entry.status, "unread_reply" in entry]), [["delete_model", expected, false], ["bind_connections", expected, false]]);
  });
}
