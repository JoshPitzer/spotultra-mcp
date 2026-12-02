import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { cliEnvironment, temporary } from "./corpus-fixture.mjs";

const run = promisify(execFile);
const entry = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const runtime = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const config = JSON.parse(await readFile(new URL("../config/data/cli-discovery.json", import.meta.url), "utf8"));
const discovery = ["cli", "register", "--cli-executable"];
const summary = "semantic models, interactive reports and source profiling";

async function fixture(t) {
  const folder = await temporary(t, "mcp-cli-discovery-");
  const home = join(folder, "state");
  const launcher = join(folder, "selected launcher");
  const interpreter = join(folder, "selected interpreter");
  const data = join(folder, "spotultra", "data");
  const descriptor = join(data, config.descriptor_file);
  const calls = join(folder, "discovery-calls");
  const trace = join(folder, "discovery-io");
  const preload = join(folder, "discovery-trace.mjs");
  const env = cliEnvironment();
  const scope = ["--home", home];
  await mkdir(data, { recursive: true });
  await writeFile(interpreter, "", { mode: 0o755 });
  const setVersion = async (version, capability_summary = summary) => {
    await writeFile(descriptor, JSON.stringify({ schema_version: 1, package: "spotultra", version, capability_summary }));
  };
  await setVersion("0.1.2");
  await writeFile(launcher, `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
if (process.argv[2] !== "mcp-discovery" || process.argv.length !== 3) process.exit(2);
appendFileSync(${JSON.stringify(calls)}, "called\\n");
console.log(${JSON.stringify(JSON.stringify({ schema_version: 1, package: "spotultra", interpreter, descriptor_path: descriptor }))});
`, { mode: 0o755 });

  await writeFile(preload, `import { appendFileSync } from "node:fs";
import files from "node:fs/promises";
import { basename, dirname } from "node:path";
import { syncBuiltinESMExports } from "node:module";
const trace = ${JSON.stringify(trace)};
for (const method of ["open", "stat"]) {
  const original = files[method];
  files[method] = (path, ...args) => {
    if (typeof path === "string" && (
        basename(dirname(path)) === ${JSON.stringify(config.receipt_directory)} ||
        basename(path) === ${JSON.stringify(config.descriptor_file)} ||
        basename(path) === "selected launcher" ||
        basename(path) === "selected interpreter")) {
      appendFileSync(trace, method + ":" + (basename(dirname(path)) === ${JSON.stringify(config.receipt_directory)} ? "receipt" : basename(path)) + String.fromCharCode(10));
    }
    return original(path, ...args);
  };
}
syncBuiltinESMExports();
`);
  const execute = (args) => run(process.execPath, [entry, ...scope, ...args], { cwd: folder, env, timeout: 10000 });
  async function connection(extra = [], options) {
    const client = new Client({ name: "mcp-cli-discovery-fixture", version: "1" }, options);
    t.after(() => client.close());
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ["--import", pathToFileURL(preload).href, entry, ...scope, ...extra], cwd: folder, env, stderr: "pipe",
    }));
    return client;
  }
  return { folder, home, launcher, interpreter, descriptor, calls, trace, setVersion, execute, connection };
}

function instructions(client, topics) {
  const args = topics === undefined ? {} : { topics };
  return client.callTool({ name: runtime.tools.instructions.name, arguments: args });
}

async function expectSilent(client) {
  assert.equal(client.getInstructions(), runtime.instructions);
  const { tools } = await client.listTools();
  assert.doesNotMatch(JSON.stringify(tools), /local-cli|mcp-discovery|SpotUltra CLI/u);
  const start = await instructions(client);
  assert.doesNotMatch(start.content[0].text, /local-cli|mcp-discovery|SpotUltra CLI/u);
  const status = await client.callTool({ name: runtime.tools.status.name, arguments: {} });
  assert.equal(Object.hasOwn(JSON.parse(status.content[0].text), "cli"), false);
  const unavailable = await instructions(client, [config.topic]);
  assert.equal(unavailable.isError, true);
}

test("a fresh MCP connection has no optional CLI context or receipt writes without a registration", async (t) => {
  const where = await fixture(t);
  const client = await where.connection();
  try {
    await expectSilent(client);
    assert.equal(await readFile(where.trace, "utf8"), "open:receipt\n");
    await assert.rejects(readFile(where.calls), { code: "ENOENT" });
    await assert.rejects(readdir(where.home), { code: "ENOENT" });
  } finally {
    await client.close();
  }
});

test("a registered CLI adds one startup notice and exposes the selected launcher only on request", { skip: process.platform === "win32" }, async (t) => {
  const where = await fixture(t);
  await assert.rejects(where.execute([...discovery, "relative"]), /cli_discovery_launcher_invalid/u);
  const registered = await where.execute([...discovery, where.launcher]);
  assert.equal(JSON.parse(registered.stdout).version, "0.1.2");
  const client = await where.connection();
  try {
    const standard = client.getInstructions();
    assert.ok(standard.endsWith(runtime.instructions));
    const prefix = standard.slice(0, 512);
    assert.ok(prefix.startsWith("Call spotultra_status first. If the task requires creating or modifying a semantic model or an interactive report, use the SpotUltra CLI for that work."));
    assert.match(prefix, /Registered SpotUltra CLI 0\.1\.2 supports semantic models, interactive reports and source profiling/u);
    assert.ok(prefix.includes('spotultra_instructions with topics ["local-cli"]'));
    assert.equal((standard.match(/local-cli/gu) ?? []).length, 1);
    assert.ok(!standard.includes(await realpath(where.launcher)));
    const listed = JSON.stringify(await client.listTools());
    assert.doesNotMatch(listed, /mcp-discovery|SpotUltra CLI/u);
    assert.equal((listed.match(/local-cli/gu) ?? []).length, 1);
    assert.ok(!listed.includes(await realpath(where.launcher)));
    const start = (await instructions(client)).content[0].text;
    const route = start.indexOf('topics: ["local-cli"]');
    assert.ok(start.indexOf("1. Call `spotultra_status`") >= 0);
    assert.ok(start.indexOf("1. Call `spotultra_status`") < route && route < start.indexOf("Pick the server"));
    assert.match(start, /registered SpotUltra CLI supports semantic models, interactive reports and source profiling/u);
    assert.match(start, /## Next topics[\s\S]*- `local-cli`/u);
    assert.ok(!start.includes(await realpath(where.launcher)));
    assert.doesNotMatch((await instructions(client, ["servers"])).content[0].text, /local-cli|SpotUltra CLI/u);
    const detail = await instructions(client, [config.topic, "servers"]);
    assert.equal(Boolean(detail.isError), false);
    const invocation = JSON.parse(detail.content[0].text.split("\n").find((line) => line.startsWith('{"executable":')));
    assert.deepEqual(invocation, { executable: await realpath(where.launcher), args: ["capabilities"] });
    const guide = (await client.listTools()).tools.find((tool) => tool.name === runtime.tools.instructions.name);
    assert.ok(guide.inputSchema.properties.topic.enum.includes(config.topic));
    const single = await client.callTool({ name: runtime.tools.instructions.name, arguments: { topic: config.topic } });
    assert.equal(Boolean(single.isError), false);
    assert.ok(single.content[0].text.includes(await realpath(where.launcher)));
    const status = await client.callTool({ name: runtime.tools.status.name, arguments: {} });
    assert.equal(Object.hasOwn(JSON.parse(status.content[0].text), "cli"), false);

    const operations = (await readFile(where.trace, "utf8")).trim().split("\n").sort();
    assert.deepEqual(operations, [
      "open:mcp-discovery.json", "open:receipt", "stat:selected interpreter", "stat:selected launcher",
    ]);

    await where.setVersion("0.1.3", "x".repeat(config.max_summary_chars));
    assert.equal(client.getInstructions(), standard);
    const fresh = await where.connection(["--data-home", join(where.folder, "changed data root")], {
      versionNegotiation: { mode: "pin", protocolVersion: "2026-07-28" },
    });
    try {
      assert.equal(fresh.getProtocolEra(), "modern");
      const freshPrefix = fresh.getInstructions().slice(0, 512);
      assert.match(freshPrefix, /Registered SpotUltra CLI 0\.1\.3/u);
      assert.ok(freshPrefix.includes('spotultra_instructions with topics ["local-cli"]'));
    } finally {
      await fresh.close();
    }
    const anotherProfile = await where.connection(["--config", join(where.folder, "other profile.json")]);
    try {
      await expectSilent(anotherProfile);
    } finally {
      await anotherProfile.close();
    }
    assert.equal(await readFile(where.calls, "utf8"), "called\n");
  } finally {
    await client.close();
  }
});

test("stale or malformed registration stays silent and uninstall needs no hook", { skip: process.platform === "win32" }, async (t) => {
  const where = await fixture(t);
  await where.execute([...discovery, where.launcher]);
  async function silent() {
    const client = await where.connection();
    try { await expectSilent(client); }
    finally { await client.close(); }
  }

  await rename(where.interpreter, where.interpreter + ".moved");
  await silent();
  let diagnostics = JSON.parse((await where.execute(["cli", "status"])).stdout);
  assert.equal(diagnostics.registration.state, "stale");
  assert.equal(diagnostics.catalog.ready, false);
  await rename(where.interpreter + ".moved", where.interpreter);
  await where.setVersion("0.1.2", "x".repeat(config.max_summary_chars + 1));
  await silent();
  await writeFile(where.descriptor, "x".repeat(config.max_bytes + 1));
  await silent();
  await where.setVersion("0.1.2");
  await rm(where.launcher);
  await silent();
  await where.execute(["cli", "unregister"]);
  await silent();
  diagnostics = JSON.parse((await where.execute(["cli", "status"])).stdout);
  assert.equal(diagnostics.registration.state, "unregistered");
  assert.equal(await readFile(where.calls, "utf8"), "called\n");
});
