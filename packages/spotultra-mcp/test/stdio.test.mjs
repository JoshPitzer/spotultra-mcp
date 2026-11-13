import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const catalog = JSON.parse(await readFile(new URL("../data/microsoft-upstreams.json", import.meta.url), "utf8"));

async function isolated(t) {
  const home = await mkdtemp(join(tmpdir(), "spotultra-stdio-regression-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  for (const name of Object.values(settings.environment)) delete env[name];
  return { home, env, flags: ["--home", home, "--config", join(home, "profile.json")] };
}

async function clientFor(t) {
  const { home, env, flags } = await isolated(t);
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, ...flags], env, stderr: "pipe" });
  const client = new Client({ name: "stdio-regression", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(transport, { timeout: 5000, maxTotalTimeout: 5000 });
  const result = await client.listTools();
  assert.equal(result.tools.length, 1);
  assert.equal(result.tools[0].name, settings.tool.name);
  assert.equal(result.tools[0].annotations.destructiveHint, true);
  return { client, tool: result.tools[0], home };
}

test("CLI help works outside checkout without creating state", async (t) => {
  const { home, env, flags } = await isolated(t);
  const result = await run(process.execPath, [cli, "--help", ...flags], { env, cwd: home });
  assert.equal(result.stdout, settings.help);
  assert.deepEqual(await readdir(home), []);
});

test("help, --help and -h print the same usage", async (t) => {
  const { home, env } = await isolated(t);
  for (const argument of ["help", "--help", "-h"]) {
    const result = await run(process.execPath, [cli, argument], { env, cwd: home });
    assert.equal(result.stdout, settings.help);
  }
  assert.match(settings.help, /setup --data-home <path>/u);
});

test("unknown commands, stray arguments and options name the bad token", async (t) => {
  const { home, env, flags } = await isolated(t);
  for (const [values, token] of [[["frobnicate"], "frobnicate"], [["auth", "status"], "auth status"], [["setup", "extra"], "extra"], [["--bogus"], "--bogus"]]) {
    const failure = await run(process.execPath, [cli, ...values, ...flags], { env, cwd: home }).then(() => assert.fail("expected failure"), (error) => error);
    assert.equal(failure.code, 1);
    const reply = JSON.parse(failure.stderr);
    assert.equal(reply.error.code, "cli_argument_invalid");
    assert.ok(reply.error.message.includes(`'${token}'`));
    assert.ok(reply.error.message.includes("help"));
  }
});

test("status is local, reports data not set up and creates no token or selection files", async (t) => {
  const { home, env, flags } = await isolated(t);
  const result = await run(process.execPath, [cli, "status", ...flags], { env, cwd: home });
  const status = JSON.parse(result.stdout);
  assert.equal(status.data.state, "not_set_up");
  assert.equal(status.data.recorded_in, join(home, settings.storage.data_location_file));
  assert.equal(status.authentication.configured, false);
  assert.equal(status.authentication.account_selected, false);
  assert.deepEqual(await readdir(home), []);
});

test("an unreadable data-location record leaves the product working with one warning", async (t) => {
  const { home, env, flags } = await isolated(t);
  const record = join(home, settings.storage.data_location_file);
  await writeFile(record, "not json{");
  const result = await run(process.execPath, [cli, "status", ...flags], { env, cwd: home });
  assert.equal(JSON.parse(result.stdout).data.state, "record_invalid");
  const warning = JSON.parse(result.stderr.trim());
  assert.equal(warning.warning.code, "data_location_invalid");
  assert.ok(warning.warning.message.includes(record));
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, ...flags], env, stderr: "pipe" });
  const client = new Client({ name: "stdio-corrupt-record", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(transport, { timeout: 5000, maxTotalTimeout: 5000 });
  assert.equal((await client.listTools()).tools.length, 1);
  assert.match(client.getInstructions(), /File downloads are unavailable/u);
});

test("real stdio client discovers one broker and pages offline server summaries", async (t) => {
  const { client, tool, home } = await clientFor(t);
  const first = await client.callTool({ name: tool.name, arguments: { mode: "search", limit: 2 } }, { toolDefinition: tool });
  assert.equal(first.isError, false);
  const page = JSON.parse(first.content[0].text);
  assert.equal(page.total, catalog.upstreams.length + Object.keys(settings.authored_servers).length);
  assert.equal(page.items.length, 2);
  assert.equal(page.next_offset, 2);
  assert.equal(page.items.every((item) => item.source === "shipped"), true);
  assert.equal(page.items.some((item) => "inputSchema" in item), false);
  const next = await client.callTool({ name: tool.name, arguments: { mode: "search", offset: page.next_offset, limit: 2 } }, { toolDefinition: tool });
  assert.notEqual(JSON.parse(next.content[0].text).items[0].server_id, page.items[0].server_id);
  assert.deepEqual(await readdir(home), []);
});

test("stdio rejects oversized pages and missing context before touching an upstream", async (t) => {
  const { client, tool, home } = await clientFor(t);
  const oversized = await client.callTool({ name: tool.name, arguments: { mode: "search", limit: settings.gateway_limits.max_page_size + 1 } }, { toolDefinition: tool });
  assert.equal(oversized.isError, true);
  assert.equal(JSON.parse(oversized.content[0].text).error.code, "invalid_request");
  const selected = catalog.upstreams.find((entry) => entry.context.length > 0);
  assert.ok(selected);
  const missing = await client.callTool({ name: tool.name, arguments: { mode: "search", server_id: selected.id } }, { toolDefinition: tool });
  assert.equal(missing.isError, true);
  assert.equal(JSON.parse(missing.content[0].text).error.code, "context_required");
  assert.deepEqual(await readdir(home), []);
});
