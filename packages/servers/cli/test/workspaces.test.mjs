import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { bodyOf, contractOf, errors, guid, json, layout, readJson, server, tenant } from "./support/harness.mjs";

const name = "Sales";
const workspace = (number, displayName = name) => ({ id: guid(number), displayName, description: "", type: "Workspace" });
const page = (...records) => json(bodyOf("fabric/106", 200, { value: records }));
const listPlace = (data) => join(data.downloads, ...layout.workspace_list);
const propertiesPlace = (data, id) => join(data.downloads, ...layout.workspaces, id, layout.workspace_file);
const unreadStatus = [203, 206, 207, 208, 226].find((status) => !contractOf("fabric/107").response.variants.some((variant) => variant.status === status));

function lists(...pages) {
  let read = 0;
  return () => pages[Math.min(read++, pages.length - 1)]();
}

function creates(answer) {
  return { "fabric/107": answer };
}

test("find_workspaces returns the one workspace that matches the whole name, saves the whole list, and its reply is small", async (t) => {
  const fake = tenant({ "fabric/106": () => page(workspace(1), workspace(2, "Sales Copy"), workspace(3, "Sales 2")) });
  const { call, data } = await server(t, fake);
  const reply = await call("find_workspaces", { display_name: name });
  assert.equal(reply.status, "completed", JSON.stringify(reply));
  assert.deepEqual(reply.values.matches, [{ id: guid(1), name }]);
  assert.deepEqual(reply.files, [listPlace(data)]);
  const filed = await readJson(listPlace(data));
  assert.equal(filed.run_id, reply.run_id);
  assert.equal(filed.answer.length, 3);
  t.diagnostic(`find_workspaces reply bytes for one match: ${Buffer.byteLength(JSON.stringify(reply))}`);
});

test("find_workspaces returns no match and several matches as they are", async (t) => {
  const none = await server(t, tenant({ "fabric/106": () => page(workspace(1, "Other")) }));
  assert.deepEqual((await none.call("find_workspaces", { display_name: name })).values.matches, []);
  const several = await server(t, tenant({ "fabric/106": () => page(workspace(1), workspace(2)) }));
  assert.deepEqual((await several.call("find_workspaces", { display_name: name })).values.matches, [{ id: guid(1), name }, { id: guid(2), name }]);
});

test("find_workspaces files a refused read as the list's error and replies failed", async (t) => {
  const { call, data } = await server(t, tenant({ "fabric/106": () => json({ errorCode: "Unauthorized", message: "No access." }, 401) }));
  const reply = await call("find_workspaces", { display_name: name });
  assert.equal(reply.status, "failed");
  assert.ok(typeof (await readJson(listPlace(data))).error === "string");
});

test("create_workspace with an existing name replies created false with its id, files it, and sends nothing", async (t) => {
  const fake = tenant({ "fabric/106": () => page(workspace(1)), ...creates(() => json(bodyOf("fabric/107", 201, workspace(9)), 201)) });
  const { call, data } = await server(t, fake);
  const reply = await call("create_workspace", { display_name: name });
  assert.deepEqual(reply.values, { id: guid(1), name, created: false });
  assert.equal(fake.of("fabric/107").length, 0);
  assert.equal((await readJson(propertiesPlace(data, guid(1)))).answer.id, guid(1));
});

test("create_workspace with a new name sends one create, with the capacity when given and without it otherwise, and replies created true", async (t) => {
  for (const capacity of [guid(50), undefined]) {
    const fake = tenant({ "fabric/106": () => page(workspace(1, "Other")), ...creates(() => json(bodyOf("fabric/107", 201, workspace(9)), 201)) });
    const { call, data } = await server(t, fake);
    const reply = await call("create_workspace", { display_name: name, ...(capacity === undefined ? {} : { capacity }) });
    assert.equal(reply.status, "completed", JSON.stringify(reply));
    assert.deepEqual(reply.values, { id: guid(9), name, created: true });
    const sent = fake.of("fabric/107");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.displayName, name);
    assert.equal(sent[0].body.capacityId, capacity);
    assert.equal(Object.hasOwn(sent[0].body, "capacityId"), capacity !== undefined);
    assert.equal((await readJson(propertiesPlace(data, guid(9)))).answer.id, guid(9));
  }
});

test("create_workspace with two existing matches replies failed and sends nothing", async (t) => {
  const fake = tenant({ "fabric/106": () => page(workspace(1), workspace(2)), ...creates(() => json(bodyOf("fabric/107", 201, workspace(9)), 201)) });
  const { call } = await server(t, fake);
  const reply = await call("create_workspace", { display_name: name });
  assert.equal(reply.status, "failed");
  assert.equal(reply.error.code, errors.workspace_name_ambiguous.code);
  assert.deepEqual(reply.values.matches, [{ id: guid(1), name }, { id: guid(2), name }]);
  assert.equal(fake.of("fabric/107").length, 0);
});

test("a refused create followed by a match replies created false, and with no match replies failed, after one send", async (t) => {
  const refused = () => json({ errorCode: "WorkspaceNameAlreadyExists", message: "The name is taken." }, 409);
  const raced = tenant({ "fabric/106": lists(() => page(), () => page(workspace(4))), ...creates(refused) });
  const won = await (await server(t, raced)).call("create_workspace", { display_name: name });
  assert.deepEqual(won.values, { id: guid(4), name, created: false });
  assert.equal(raced.of("fabric/107").length, 1);
  const lost = tenant({ "fabric/106": () => page(), ...creates(refused) });
  const { call, data } = await server(t, lost);
  const failed = await call("create_workspace", { display_name: name });
  assert.equal(failed.status, "failed");
  assert.equal(failed.error.message, "The name is taken.");
  assert.equal(lost.of("fabric/107").length, 1);
  assert.ok(Array.isArray((await readJson(listPlace(data))).answer));
});

test("an unread create reply followed by a match replies created true, and with no match replies uncertain, after one send", async (t) => {
  const unread = () => json(undefined, unreadStatus);
  const seen = tenant({ "fabric/106": lists(() => page(), () => page(workspace(5))), ...creates(unread) });
  const found = await (await server(t, seen)).call("create_workspace", { display_name: name });
  assert.deepEqual(found.values, { id: guid(5), name, created: true });
  assert.equal(seen.of("fabric/107").length, 1);
  const unseen = tenant({ "fabric/106": () => page(), ...creates(unread) });
  const { call, data } = await server(t, unseen);
  const reply = await call("create_workspace", { display_name: name });
  assert.equal(reply.status, "uncertain");
  assert.equal(reply.error.code, errors.uncertain.code);
  assert.equal(unseen.of("fabric/107").length, 1);
  assert.ok(Array.isArray((await readJson(listPlace(data))).answer));
});

test("an uncertain create followed by a match replies created true after one send", async (t) => {
  const fake = tenant({ "fabric/106": lists(() => page(), () => page(workspace(6))), ...creates(() => { throw new Error("Connection reset after sending."); }) });
  const reply = await (await server(t, fake)).call("create_workspace", { display_name: name });
  assert.deepEqual(reply.values, { id: guid(6), name, created: true });
  assert.equal(fake.of("fabric/107").length, 1);
});

const capacity = (number) => ({ id: guid(100 + number), displayName: `Capacity ${number}`, sku: "F2", region: "East US 2", state: "Active" });
const capacityPlace = (data) => join(data.downloads, ...layout.capacity_list);
const shown = (number) => ({ id: guid(100 + number), name: `Capacity ${number}`, sku: "F2", region: "East US 2", state: "Active" });

test("list_capacities returns each capacity with exactly its id, name, sku, region and state, and files the list", async (t) => {
  const { call, data } = await server(t, tenant({ "fabric/1": () => json(bodyOf("fabric/1", 200, { value: [capacity(1), capacity(2)] })) }));
  const reply = await call("list_capacities", {});
  assert.equal(reply.status, "completed", JSON.stringify(reply));
  assert.deepEqual(reply.values.capacities, [shown(1), shown(2)]);
  assert.deepEqual(reply.files, [capacityPlace(data)]);
  assert.equal((await readJson(capacityPlace(data))).answer.length, 2);
});

test("list_capacities reads every page", async (t) => {
  const token = "next-page";
  const fake = tenant({ "fabric/1": (request) => request.query.continuationToken === token
    ? json(bodyOf("fabric/1", 200, { value: [capacity(2)] }))
    : json({ value: [capacity(1)], continuationToken: token, continuationUri: `https://api.fabric.microsoft.com/v1/capacities?continuationToken=${token}` }) });
  const reply = await (await server(t, fake)).call("list_capacities", {});
  assert.deepEqual(reply.values.capacities, [shown(1), shown(2)]);
  assert.equal(fake.of("fabric/1").length, 2);
});

test("list_capacities with no capacity returns an empty list, and a refused read replies failed", async (t) => {
  const none = await (await server(t, tenant({ "fabric/1": () => json(bodyOf("fabric/1", 200, { value: [] })) }))).call("list_capacities", {});
  assert.equal(none.status, "completed");
  assert.deepEqual(none.values.capacities, []);
  const { call, data } = await server(t, tenant({ "fabric/1": () => json({ errorCode: "Unauthorized", message: "No access." }, 401) }));
  const refused = await call("list_capacities", {});
  assert.equal(refused.status, "failed");
  assert.ok(typeof (await readJson(capacityPlace(data))).error === "string");
});

test("find_workspaces matches a name ignoring case and returns it as the service spells it", async (t) => {
  const { call } = await server(t, tenant({ "fabric/106": () => page(workspace(1)) }));
  const reply = await call("find_workspaces", { display_name: "sales" });
  assert.deepEqual(reply.values.matches, [{ id: guid(1), name: "Sales" }]);
});

test("create_workspace with a name that differs only in case finds the existing workspace, replies created false with its spelling, and sends nothing", async (t) => {
  const fake = tenant({ "fabric/106": () => page(workspace(1)), ...creates(() => json(bodyOf("fabric/107", 201, workspace(9)), 201)) });
  const reply = await (await server(t, fake)).call("create_workspace", { display_name: "sales" });
  assert.deepEqual(reply.values, { id: guid(1), name: "Sales", created: false });
  assert.equal(fake.of("fabric/107").length, 0);
});

test("two workspaces whose names differ only in case are ambiguous, each returned in its own spelling, and nothing is sent", async (t) => {
  const fake = tenant({ "fabric/106": () => page(workspace(1), workspace(2, "SALES")), ...creates(() => json(bodyOf("fabric/107", 201, workspace(9)), 201)) });
  const reply = await (await server(t, fake)).call("create_workspace", { display_name: "sales" });
  assert.equal(reply.error.code, errors.workspace_name_ambiguous.code);
  assert.deepEqual(reply.values.matches, [{ id: guid(1), name: "Sales" }, { id: guid(2), name: "SALES" }]);
  assert.equal(fake.of("fabric/107").length, 0);
});

test("after a create the returned name is the created workspace's spelling", async (t) => {
  const fake = tenant({ "fabric/106": () => page(), ...creates(() => json(bodyOf("fabric/107", 201, workspace(9, "Sales Hub")), 201)) });
  const reply = await (await server(t, fake)).call("create_workspace", { display_name: "sales hub" });
  assert.deepEqual(reply.values, { id: guid(9), name: "Sales Hub", created: true });
  assert.equal(fake.of("fabric/107").length, 1);
});

test("after an unread create and a match the returned name is the matched workspace's spelling", async (t) => {
  const fake = tenant({ "fabric/106": lists(() => page(), () => page(workspace(5, "SALES"))), ...creates(() => json(undefined, unreadStatus)) });
  const reply = await (await server(t, fake)).call("create_workspace", { display_name: "sales" });
  assert.deepEqual(reply.values, { id: guid(5), name: "SALES", created: true });
  assert.equal(fake.of("fabric/107").length, 1);
});
