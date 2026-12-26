import assert from "node:assert/strict";
import test from "node:test";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { loadConfiguration } from "../dist/configuration/load.js";
import { createApplication } from "../dist/composition/application.js";

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const refusals = JSON.parse(await readFile(new URL("../config/hosting/errors.json", import.meta.url), "utf8")).refusals;
const corpus = process.env.SPOTULTRA_TEST_CORPUS_ROOT ?? fileURLToPath(new URL("../../../../spotultra-corpus", import.meta.url));
const cli = settings.authored_servers.cli;
const extension = settings.direct_host.file_extension;
const accountAliases = JSON.parse(await readFile(new URL("./fixtures/windows-account-aliases.json", import.meta.url), "utf8"));

async function configured(t, { create = true } = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-direct-endpoint-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configuration = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, {
    home: join(directory, "state"), data_home: join(directory, "spotultra-data"), profile: join(directory, "profile.json"),
  });
  if (create) await mkdir(configuration.data_home);
  return { ...configuration, corpus_root: corpus, corpus_source: "option" };
}

function folderOf(configuration) {
  return join(configuration.data_home, settings.data.endpoints_directory, "cli");
}

async function started(t, configuration) {
  const application = await createApplication(configuration, async () => configuration);
  t.after(() => application.close());
  return application;
}

async function recordOf(configuration) {
  return JSON.parse(await readFile(join(folderOf(configuration), `${process.pid}${extension}`), "utf8"));
}

function rawRequest(url, headers, body) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.once("error", reject);
      response.once("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.once("error", reject);
    request.end(body);
  });
}

const initialize = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "direct-endpoint-test", version: "0.0.0" } } });

function trusteeSid(trustee, user) {
  const relativeId = accountAliases[trustee];
  return relativeId === undefined ? trustee : `${user.replace(/-[0-9]+$/u, "")}-${relativeId}`;
}

function withSidTrustee(entry, user) {
  const fields = entry.split(";");
  fields.push(trusteeSid(fields.pop(), user));
  return fields.join(";");
}

async function windowsAccess(t, path) {
  const system = join(process.env.SystemRoot, "System32");
  const run = promisify(execFile);
  const user = /(?<=")S-1-[0-9]+(?:-[0-9]+)+(?="\s*$)/u.exec((await run(join(system, "whoami.exe"), ["/user", "/fo", "csv", "/nh"])).stdout)[0];
  const saved = await mkdtemp(join(tmpdir(), "spotultra-acl-"));
  t.after(() => rm(saved, { recursive: true, force: true }));
  await run(join(system, "icacls.exe"), [path, "/save", join(saved, "acl")]);
  const dacl = /D:([A-Z]*)((?:\([^)]*\))*)/u.exec(await readFile(join(saved, "acl"), "utf16le"));
  return { user, protectedList: dacl[1].includes("P"), entries: [...dacl[2].matchAll(/\(([^)]*)\)/gu)].map((entry) => withSidTrustee(entry[1], user)) };
}

async function deadProcess() {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await once(child, "exit");
  return child.pid;
}

test("the CLI server's direct endpoint opens with the application, is written to a file only the user can read on every platform, serves the CLI tools to the key in that file, and is removed at close", async (t) => {
  const configuration = await configured(t);
  const application = await createApplication(configuration, async () => configuration);
  let closed = false;
  t.after(() => closed ? undefined : application.close());
  const folder = folderOf(configuration);
  assert.deepEqual(await readdir(folder), [`${process.pid}${extension}`]);
  if (process.platform !== "win32") {
    assert.equal((await stat(folder)).mode & 0o777, 0o700);
    assert.equal((await stat(join(folder, `${process.pid}${extension}`))).mode & 0o777, 0o600);
  } else {
    const access = await windowsAccess(t, join(folder, `${process.pid}${extension}`));
    assert.equal(access.protectedList, true);
    assert.deepEqual(access.entries, [`A;;FA;;;${access.user}`]);
  }
  const record = await recordOf(configuration);
  assert.deepEqual(Object.keys(record).sort(), ["endpoint", "key", "pid", "started_utc"]);
  assert.equal(record.pid, process.pid);
  assert.match(record.endpoint, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/u);
  assert.match(record.key, /^[0-9a-f]{64}$/u);
  assert.ok(Math.abs(Date.parse(record.started_utc) - Date.now()) < 60000);
  const client = new Client({ name: "direct-endpoint-test", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(record.endpoint), { requestInit: { headers: { Authorization: `Bearer ${record.key}` } } }));
  const tools = (await client.listTools()).tools.map((tool) => tool.name);
  assert.ok(tools.includes("deploy_item") && tools.includes("read_status"), tools.join());
  const reply = await client.callTool({ name: "read_status", arguments: { subject: { kind: "template-preview" }, run_id: "no-such-run", step: 1, hold_seconds: 1 } });
  assert.equal(JSON.parse(reply.content[0].text).error.code, "run_unknown");
  await client.close();
  await application.close();
  closed = true;
  assert.deepEqual(await readdir(folder), []);
});

test("a tool call larger than the SDK's default body bound reaches the tool, since the direct endpoint has no size limit", async (t) => {
  const configuration = await configured(t);
  await started(t, configuration);
  const record = await recordOf(configuration);
  const client = new Client({ name: "direct-endpoint-test", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(record.endpoint), { requestInit: { headers: { Authorization: `Bearer ${record.key}` } } }));
  const args = { subject: { kind: "template-preview" }, workspace: "00000000-0000-4000-8000-000000000010", type: "SemanticModel", payload: "a".repeat(5 * 1024 * 1024), step: 1 };
  assert.ok(JSON.stringify(args).length > 4 * 1024 * 1024);
  const reply = await client.callTool({ name: "deploy_item", arguments: args });
  const error = JSON.parse(reply.content[0].text).error;
  assert.equal(error.code, "input_invalid");
  assert.ok(error.message.includes("display_name"), error.message);
});

test("the direct endpoint refuses a wrong key as denied before anything runs", async (t) => {
  const configuration = await configured(t);
  await started(t, configuration);
  const record = await recordOf(configuration);
  const denied = await rawRequest(record.endpoint, { Authorization: "Bearer wrong" }, initialize);
  assert.equal(denied.status, 403);
  assert.deepEqual(JSON.parse(denied.body), { error: refusals.denied });
});

test("a direct endpoint whose server cannot start refuses each call with the start failure's code and message, and the gateway keeps working", async (t) => {
  const configuration = await configured(t);
  const missing = join(configuration.data_home, "no-corpus");
  const application = await started(t, { ...configuration, corpus_root: missing });
  const record = await recordOf(configuration);
  const refused = await rawRequest(record.endpoint, { Authorization: `Bearer ${record.key}` }, initialize);
  assert.equal(refused.status, 503);
  const error = JSON.parse(refused.body).error;
  assert.equal(error.code, "corpus_root_missing");
  assert.ok(error.message.includes(missing), error.message);
  await assert.rejects(application.gateway.execute({ server_id: "no-such/server", tool: "any", arguments: {} }), { code: "server_not_found" });
});

test("an endpoint file or temporary file left by a process that has ended is removed when the application opens its own, and a live process's files are kept", async (t) => {
  const configuration = await configured(t);
  const folder = folderOf(configuration);
  await mkdir(folder, { recursive: true });
  const dead = await deadProcess();
  const stale = `${dead}${extension}`;
  const live = `${process.ppid}${extension}`;
  const stalePending = `${dead}${extension}.0b2c1f3e-1111-4222-8333-444455556666.pending`;
  const livePending = `${process.ppid}${extension}.0b2c1f3e-1111-4222-8333-444455556667.pending`;
  const other = "notes.txt";
  for (const name of [stale, stalePending, live, livePending, other]) await writeFile(join(folder, name), "{}");
  await started(t, configuration);
  assert.deepEqual((await readdir(folder)).sort(), [live, livePending, `${process.pid}${extension}`, other].sort());
});

test("no direct endpoint is opened when spotultra-data is not ready or the CLI server is turned off", async (t) => {
  const absent = await configured(t, { create: false });
  await started(t, absent);
  await assert.rejects(readdir(folderOf(absent)), { code: "ENOENT" });
  const off = await configured(t);
  await started(t, { ...off, profile: { ...off.profile, disabled_servers: [cli.id] } });
  await assert.rejects(readdir(folderOf(off)), { code: "ENOENT" });
});
