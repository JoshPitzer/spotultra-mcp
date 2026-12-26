import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { bodyOf, context, dataFolder, errors, guid, json, work, project, projectAnswers, readJson, server, tenant, tools, writeJson } from "./support/harness.mjs";

const workspace = guid(10);
const model = guid(20);
const group = (personal) => bodyOf("fabric/113", 200, { id: workspace, displayName: personal ? "My workspace" : "Sales", type: personal ? "Personal" : "Workspace" });

test("the server lists exactly the configured tools", async (t) => {
  const { client } = await server(t, tenant({}));
  const listed = (await client.listTools()).tools.map((tool) => tool.name).sort();
  assert.deepEqual(listed, tools.map((tool) => tool.name).sort());
  assert.equal(listed.length, tools.length);
});

test("read_workspace without a subject reads at once and files the workspace under lookups, with the run id in it", async (t) => {
  const fake = tenant({ "fabric/113": () => json(group(false)) });
  const { call, data } = await server(t, fake);
  const reply = await call("read_workspace", { workspace });
  assert.equal(reply.status, "completed");
  const place = join(data.downloads, "non-project", "lookups", "workspaces", workspace, "properties.json");
  assert.deepEqual(reply.files, [place]);
  const filed = await readJson(place);
  assert.equal(filed.run_id, reply.run_id);
  assert.equal(filed.answer.displayName, "Sales");
});

test("read_model with a subject replies running, records the entry before reading, and the status tool gives the final reply with the step's file", async (t) => {
  const fake = tenant({ "fabric/113": () => json(group(false)), "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "Sales model" })) });
  const { call, settle, data } = await server(t, fake);
  const subject = project();
  const args = { subject, workspace, item: model, step: 1 };
  const first = await call("read_model", args);
  assert.equal(first.status, "running");
  assert.equal(first.status_tool, "read_status");
  assert.equal(first.wait_seconds, 10);
  assert.deepEqual(first.handle, { workspace, item: model });
  const done = await settle(first, args);
  assert.equal(done.status, "completed");
  const root = projectAnswers(data, subject);
  assert.deepEqual(done.files, [join(root, "run", "001", "model", "properties.json")]);
  assert.equal((await readJson(done.files[0])).answer.name, "Sales model");
  assert.equal((await readJson(join(root, model, "model", "properties.json"))).run_id, first.run_id);
  const recorded = await readJson(join(root, "outcome.json"));
  assert.equal(recorded.run_id, first.run_id);
  assert.equal(recorded.steps["1"].tool, "read_model");
  assert.equal(recorded.steps["1"].status, "completed");
});

test("a model in the personal workspace is read with the personal-workspace operation", async (t) => {
  const fake = tenant({ "fabric/113": () => json(group(true)), "power-bi/93": () => json(bodyOf("power-bi/93", 200, { id: model, name: "Mine" })) });
  const { call, settle } = await server(t, fake);
  const args = { subject: project(), workspace, item: model };
  const done = await settle(await call("read_model", args), args);
  assert.equal(done.status, "completed");
  assert.equal(fake.of("power-bi/93").length, 1);
  assert.equal(fake.of("power-bi/164").length, 0);
});

test("a step number that already has an entry sends nothing, a wrong run id is refused, and a status tool for another tool's step reports step_not_started", async (t) => {
  const fake = tenant({ "fabric/113": () => json(group(false)), "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "M" })) });
  const { call, settle } = await server(t, fake);
  const subject = project();
  const args = { subject, workspace, item: model };
  const done = await settle(await call("read_model", args), args);
  const again = await call("read_model", { ...args, run_id: done.run_id, step: 1 });
  assert.equal(again.status, "failed");
  assert.equal(again.error.code, errors.step_already_done.code);
  assert.equal(again.run_id, done.run_id);
  assert.equal(fake.of("power-bi/164").length, 1);
  const wrong = await call("read_model", { ...args, run_id: "not-the-run", step: 2 });
  assert.equal(wrong.error.code, errors.run_unknown.code);
  const other = await call("deploy_status", { subject, run_id: done.run_id, step: 1 });
  assert.equal(other.error.code, errors.step_not_started.code);
});

test("the first call of a run repeated with its start token starts nothing and gives the run's id", async (t) => {
  const fake = tenant({ "fabric/113": () => json(group(false)), "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "M" })) });
  const { call, settle } = await server(t, fake);
  const args = { subject: project(), workspace, item: model, start_token: "token-1" };
  const first = await settle(await call("read_model", args), args);
  const repeated = await call("read_model", args);
  assert.equal(repeated.error.code, errors.step_already_done.code);
  assert.equal(repeated.run_id, first.run_id);
  const fresh = await call("read_model", { ...args, start_token: "token-2" });
  assert.notEqual(fresh.run_id, first.run_id);
  assert.equal(fresh.status, "running");
  assert.equal((await settle(fresh, args)).status, "completed");
});

test("a failed read files the error in place of the answer and maps a missing item to item_not_found", async (t) => {
  const fake = tenant({ "fabric/113": () => json(group(false)), "power-bi/164": () => json({ error: { code: "PowerBIEntityNotFound", message: "not here" } }, 404) });
  const { call, settle } = await server(t, fake);
  const args = { subject: project(), workspace, item: model };
  const done = await settle(await call("read_model", args), args);
  assert.equal(done.status, "failed");
  assert.equal(done.error.code, "item_not_found");
  const filed = await readJson(done.files[0]);
  assert.equal(typeof filed.error, "string");
  assert.equal(filed.answer, undefined);
});

test("read_connections lists every page and files the items as the connection list", async (t) => {
  const page = (ids, next) => bodyOf("fabric/15", 200, { value: ids.map((id) => ({ ...bodyOf("fabric/15", 200).value?.[0], id: guid(id), displayName: `C${id}`, connectivityType: "ShareableCloud", privacyLevel: "Organizational", connectionDetails: { type: "SQL", path: "x" }, credentialDetails: { credentialType: "Basic", singleSignOnType: "None", connectionEncryption: "NotEncrypted", skipTestConnection: false } })), ...(next ? { continuationToken: "t", continuationUri: "https://api.fabric.microsoft.com/v1/connections?continuationToken=t" } : {}) });
  const fake = tenant({ "fabric/15": (call) => json(call.query.continuationToken ? page([3]) : page([1, 2], true)) });
  const { call, data } = await server(t, fake);
  const reply = await call("read_connections", {});
  assert.equal(reply.status, "completed", JSON.stringify(reply));
  const filed = await readJson(join(data.downloads, "non-project", "sources", "connection-list", "list.json"));
  assert.deepEqual(filed.answer.map((entry) => entry.id), [guid(1), guid(2), guid(3)]);
  assert.equal(context.tenant_id.length > 0, true);
});

test("read_connections reads every page whatever the number of connections, with no count of pages or items", async (t) => {
  const connection = (id) => ({ id: guid(id), displayName: `C${id}`, connectivityType: "ShareableCloud", privacyLevel: "Organizational", connectionDetails: { type: "SQL", path: "x" }, credentialDetails: { credentialType: "Basic", singleSignOnType: "None", connectionEncryption: "NotEncrypted", skipTestConnection: false } });
  const page = (from, to, next) => bodyOf("fabric/15", 200, { value: Array.from({ length: to - from }, (_, index) => connection(from + index + 1)), ...(next === undefined ? {} : { continuationToken: next, continuationUri: `https://api.fabric.microsoft.com/v1/connections?continuationToken=${next}` }) });
  const fake = tenant({ "fabric/15": (call) => json(call.query.continuationToken === undefined ? page(0, 150, "p2") : call.query.continuationToken === "p2" ? page(150, 300, "p3") : page(300, 310)) });
  const { call, data } = await server(t, fake);
  const reply = await call("read_connections", {});
  assert.equal(reply.status, "completed", JSON.stringify(reply));
  const filed = await readJson(join(data.downloads, "non-project", "sources", "connection-list", "list.json"));
  assert.equal(filed.answer.length, 310);
  assert.equal(fake.of("fabric/15").length, 3);
});

const sourcesOf = (id) => bodyOf(id, 200, { value: [
  { datasourceType: "Sql", connectionDetails: { server: "s.database.windows.net", database: "db" }, datasourceId: guid(31), gatewayId: guid(39) },
  { datasourceType: "Extension", connectionDetails: { path: "acct.snowflakecomputing.com;WH", kind: "Snowflake" }, datasourceId: guid(32), gatewayId: guid(39) },
  { datasourceType: "Web", connectionDetails: { url: "https://example.com/items.json" }, datasourceId: guid(33), gatewayId: guid(39) },
] });
const itemConnections = () => bodyOf("fabric/353", 200, { value: [
  { id: guid(31), connectivityType: "PersonalCloud", connectionDetails: { type: "SQL", path: "s.database.windows.net;db" } },
  { id: guid(32), connectivityType: "PersonalCloud", connectionDetails: { type: "Snowflake", path: "acct.snowflakecomputing.com;WH" } },
  { id: guid(40), displayName: "Items", connectivityType: "ShareableCloud", connectionDetails: { type: "Web", path: "https://example.com/items.json" } },
] });

for (const personal of [false, true]) {
  test(`read_data_sources files the data sources and the item's connections, each data source's type and path as a bind takes them, in ${personal ? "the personal" : "a team"} workspace`, async (t) => {
    const listing = personal ? "power-bi/101" : "power-bi/174";
    const fake = tenant({ "fabric/113": () => json(group(personal)), [listing]: () => json(sourcesOf(listing)), "fabric/353": () => json(itemConnections()) });
    const { call, settle, data } = await server(t, fake);
    const subject = project();
    const args = { subject, workspace, item: model };
    const done = await settle(await call("read_data_sources", args), args);
    assert.equal(done.status, "completed", JSON.stringify(done));
    const root = join(projectAnswers(data, subject), model, "data-sources");
    const sources = await readJson(join(root, "list.json"));
    assert.deepEqual(sources.answer.map((entry) => entry.datasourceType), ["Sql", "Extension", "Web"]);
    const connections = await readJson(join(root, "connections.json"));
    assert.equal(connections.run_id, done.run_id);
    assert.deepEqual(connections.answer.map((entry) => [entry.connectionDetails.type, entry.connectionDetails.path]), [["SQL", "s.database.windows.net;db"], ["Snowflake", "acct.snowflakecomputing.com;WH"], ["Web", "https://example.com/items.json"]]);
    assert.deepEqual(fake.of("fabric/353").map((made) => made.path), [`/v1/workspaces/${workspace}/items/${model}/connections`]);
    assert.equal(fake.of(personal ? "power-bi/174" : "power-bi/101").length, 0);
    assert.equal(done.files.length, 2);
  });
}

test("read_data_sources files the error in connections.json when the item's connections cannot be read, and keeps the data sources it read", async (t) => {
  const fake = tenant({ "fabric/113": () => json(group(false)), "power-bi/174": () => json(sourcesOf("power-bi/174")), "fabric/353": () => json({ errorCode: "ItemNotFound", message: "not here" }, 404) });
  const { call, settle, data } = await server(t, fake);
  const subject = project();
  const args = { subject, workspace, item: model };
  const done = await settle(await call("read_data_sources", args), args);
  assert.equal(done.status, "failed");
  const root = join(projectAnswers(data, subject), model, "data-sources");
  assert.equal((await readJson(join(root, "list.json"))).answer.length, 3);
  const filed = await readJson(join(root, "connections.json"));
  assert.equal(typeof filed.error, "string");
  assert.equal(filed.answer, undefined);
});

for (const personal of [false, true]) {
  test(`read_data_sources files the data sources' failure in list.json and still reads and files the item's connections, completed, in ${personal ? "the personal" : "a team"} workspace`, async (t) => {
    const listing = personal ? "power-bi/101" : "power-bi/174";
    const fake = tenant({ "fabric/113": () => json(group(personal)), [listing]: () => json({ error: { code: "InvalidRequest", message: "cannot list these data sources" } }, 400), "fabric/353": () => json(itemConnections()) });
    const { call, settle, data } = await server(t, fake);
    const subject = project();
    const args = { subject, workspace, item: model };
    const done = await settle(await call("read_data_sources", args), args);
    assert.equal(done.status, "completed", JSON.stringify(done));
    assert.equal(done.error, undefined);
    const root = join(projectAnswers(data, subject), model, "data-sources");
    const sources = await readJson(join(root, "list.json"));
    assert.equal(sources.run_id, done.run_id);
    assert.equal(typeof sources.error, "string");
    assert.equal(sources.answer, undefined);
    const connections = await readJson(join(root, "connections.json"));
    assert.equal(connections.run_id, done.run_id);
    assert.deepEqual(connections.answer.map((entry) => entry.id), [guid(31), guid(32), guid(40)]);
    assert.equal(fake.of(listing).length, 1);
    assert.equal(fake.of("fabric/353").length, 1);
    assert.equal(done.files.length, 2);
  });
}

test("read_data_sources fails when the item's connections cannot be read after the data sources failed, with both errors filed", async (t) => {
  const fake = tenant({ "fabric/113": () => json(group(false)), "power-bi/174": () => json({ error: { code: "InvalidRequest", message: "cannot list these data sources" } }, 400), "fabric/353": () => json({ errorCode: "ItemNotFound", message: "not here" }, 404) });
  const { call, settle, data } = await server(t, fake);
  const subject = project();
  const args = { subject, workspace, item: model };
  const done = await settle(await call("read_data_sources", args), args);
  assert.equal(done.status, "failed");
  assert.equal(done.error.code, errors.item_not_found.code);
  const root = join(projectAnswers(data, subject), model, "data-sources");
  for (const file of ["list.json", "connections.json"]) {
    const filed = await readJson(join(root, file));
    assert.equal(typeof filed.error, "string");
    assert.equal(filed.answer, undefined);
  }
});

const scheduleReads = { refresh: { workspace: "power-bi/181", personal: "power-bi/108" }, directquery: { workspace: "power-bi/175", personal: "power-bi/102" } };

const modelReads = { workspace: "power-bi/164", personal: "power-bi/93" };
const reported = (refreshable) => ({ id: model, name: "M", ...(refreshable === undefined ? {} : { isRefreshable: refreshable }) });

for (const [type, refreshable] of [["refresh", true], ["refresh", undefined], ["directquery", false]]) {
  for (const personal of [false, true]) {
    test(`read_refresh_schedule reads the model and, with isRefreshable ${refreshable === undefined ? "absent" : refreshable}, reads and files the ${type} schedule in ${personal ? "the personal" : "a team"} workspace`, async (t) => {
      const place = personal ? "personal" : "workspace";
      const reading = scheduleReads[type][place];
      const others = Object.values(scheduleReads).flatMap((entry) => Object.values(entry)).filter((id) => id !== reading);
      const answered = { days: ["Tuesday"], times: ["05:00"], localTimeZoneId: "UTC" };
      const fake = tenant({
        "fabric/113": () => json(group(personal)),
        [modelReads[place]]: () => json(bodyOf(modelReads[place], 200, reported(refreshable))),
        [reading]: () => json(bodyOf(reading, 200, answered)),
        ...Object.fromEntries(others.map((id) => [id, () => json({ error: { code: "InvalidRequest", message: "not this schedule" } }, 400)])),
      });
      const { call, settle, data } = await server(t, fake);
      const subject = project();
      const args = { subject, workspace, item: model };
      const done = await settle(await call("read_refresh_schedule", args), args);
      assert.equal(done.status, "completed", JSON.stringify(done));
      assert.deepEqual(done.values, { schedule: type });
      const root = projectAnswers(data, subject);
      assert.deepEqual(done.files, [join(root, "run", "001", "refresh", "schedule.json")]);
      assert.deepEqual((await readJson(join(root, model, "refresh", "schedule.json"))).answer, answered);
      assert.equal(fake.of(modelReads[place]).length, 1);
      assert.equal(fake.of(reading).length, 1);
      assert.deepEqual(fake.calls.filter((made) => others.includes(made.id)), []);
    });
  }
}

test("read_refresh_schedule refuses a schedule argument at its input schema and sends nothing", async (t) => {
  const fake = tenant({ "fabric/113": () => json(group(false)) });
  const { client } = await server(t, fake);
  const refused = await client.callTool({ name: "read_refresh_schedule", arguments: { subject: project(), workspace, item: model, schedule: "directquery" } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /schedule/);
  assert.equal(fake.calls.length, 0);
});

test("a read_refresh_schedule step whose read was interrupted is read again, choosing the schedule from the model", async (t) => {
  const fake = tenant({ "fabric/113": () => json(group(false)), "power-bi/164": () => json(bodyOf("power-bi/164", 200, reported(false))), "power-bi/175": () => json(bodyOf("power-bi/175", 200, { days: ["Tuesday"], times: ["05:00"], localTimeZoneId: "UTC" })), "power-bi/181": () => json({ error: { code: "UnsupportedMediaType", message: "not this schedule" } }, 415) });
  const data = await dataFolder(t);
  const subject = project();
  await writeJson(join(projectAnswers(data, subject), "outcome.json"), { run_id: "run-1", steps: { 1: { tool: "read_refresh_schedule", status: "running", files: [], values: {}, handle: { workspace, item: model }, status_tool: "read_status", wait_seconds: 10 } } });
  const { call, settle } = await server(t, fake, data);
  const done = await settle(await call("read_status", { subject, run_id: "run-1", step: 1 }), { subject });
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(done.values, { schedule: "directquery" });
  assert.equal(fake.of("power-bi/175").length, 1);
  assert.equal(fake.of("power-bi/181").length, 0);
});

function gated() {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const fake = tenant({ "fabric/113": () => json(group(false)), "power-bi/164": async () => { await gate; return json(bodyOf("power-bi/164", 200, { id: model, name: "Held model" })); } });
  return { fake, release };
}

test("a status call with hold_seconds replies as soon as the step leaves running, and a later status call lists the same files", async (t) => {
  const { fake, release } = gated();
  const { call } = await server(t, fake, undefined, undefined, null);
  const subject = project();
  const first = await call("read_model", { subject, workspace, item: model });
  assert.equal(first.status, "running");
  const started = Date.now();
  const held = call("read_status", { subject, run_id: first.run_id, step: 1, hold_seconds: 60 });
  setTimeout(release, 50);
  const done = await held;
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.ok(Date.now() - started < 30000);
  assert.equal((await readJson(done.files[0])).answer.name, "Held model");
  const again = await call("read_status", { subject, run_id: first.run_id, step: 1, hold_seconds: 60 });
  assert.deepEqual(again.files, done.files);
});

test("a status call whose hold ends while the step still runs replies running, and a call without hold_seconds replies at once", async (t) => {
  const { fake, release } = gated();
  const { call, settle } = await server(t, fake, undefined, undefined, null);
  const subject = project();
  const first = await call("read_model", { subject, workspace, item: model });
  const started = Date.now();
  const held = await call("read_status", { subject, run_id: first.run_id, step: 1, hold_seconds: 1 });
  assert.equal(held.status, "running");
  assert.ok(Date.now() - started >= 900);
  assert.deepEqual(held.files, []);
  const now = await call("read_status", { subject, run_id: first.run_id, step: 1 });
  assert.equal(now.status, "running");
  release();
  assert.equal((await settle(first, { subject })).status, "completed");
});

test("every status tool states the hold_seconds minimum of the work configuration, and no maximum", async (t) => {
  const { client } = await server(t, tenant({}));
  const statusTools = new Set(tools.filter((tool) => tool.status_tool !== undefined).map((tool) => tool.status_tool));
  const listed = (await client.listTools()).tools.filter((tool) => statusTools.has(tool.name));
  assert.equal(listed.length, statusTools.size);
  for (const tool of listed) {
    const hold = tool.inputSchema.properties.hold_seconds;
    assert.deepEqual([hold.minimum, hold.maximum], [work.hold_seconds.minimum, undefined], tool.name);
  }
});

for (const hold of [work.hold_seconds.minimum - 1, 1.5]) {
  test(`a status tool refuses hold_seconds ${hold} at its input schema`, async (t) => {
    const { client } = await server(t, tenant({}));
    const refused = await client.callTool({ name: "read_status", arguments: { subject: project(), run_id: "run-1", step: 1, hold_seconds: hold } });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /hold_seconds/);
  });
}

test("changed work settings agree across SDK guidance, schemas and step execution", async (t) => {
  const { workConfig } = await import("../dist/src/work/config.js");
  const original = { ...workConfig };
  t.after(() => Object.assign(workConfig, original));
  Object.assign(workConfig, { default_step: 3, wait_seconds: 4, hold_seconds: { minimum: 2 } });
  const fake = tenant({ "fabric/113": () => json(group(false)), "power-bi/164": () => json(bodyOf("power-bi/164", 200, { id: model, name: "Demo" })) });
  const { call, client, settle } = await server(t, fake);
  const listed = (await client.listTools()).tools;
  assert.match(client.getInstructions(), /at least 4 seconds/);
  for (const tool of listed) {
    const { step, hold_seconds } = tool.inputSchema.properties;
    if (step) {
      assert.equal(step.minimum, 3);
      assert.match(step.description, /Defaults to 3/);
    }
    if (hold_seconds) assert.equal(hold_seconds.minimum, 2);
    if (tool.description.includes("wait the wait_seconds it gives")) assert.match(tool.description, /at least 4 seconds/);
  }
  assert.match(listed.find((tool) => tool.name === "read_model").description, /at least 4 seconds/);
  const args = { workspace, item: model, subject: project() };
  const invalid = await client.callTool({ name: "read_model", arguments: { ...args, step: 1 } });
  assert.equal(invalid.isError, true);
  const first = await call("read_model", args);
  assert.deepEqual([first.step, first.wait_seconds], [3, 4]);
  assert.equal((await settle(first, { ...args, step: 3 })).status, "completed");
});
