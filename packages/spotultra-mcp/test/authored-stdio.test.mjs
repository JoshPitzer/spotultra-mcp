import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));

test("CLI setup provisions namespaces and stdio discovery stays offline without a corpus root", async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-authored-stdio-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  for (const key of Object.values(settings.environment)) delete env[key];
  const data = join(directory, "spotultra-mcp-data");
  const args = ["--home", join(directory, "state"), "--data-home", data];
  const setup = await run(process.execPath, [cli, "setup", ...args], { env, cwd: directory });
  assert.equal(JSON.parse(setup.stdout).data_root, data);
  const authored = join(data, "user", "servers", "api-operations", "retained.txt");
  await writeFile(authored, "user-owned");
  await run(process.execPath, [cli, "setup", ...args], { env, cwd: directory });
  assert.equal(await readFile(authored, "utf8"), "user-owned");
  const client = new Client({ name: "authored-stdio-client", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, ...args], env, stderr: "pipe" }));
  const broker = (await client.listTools()).tools[0];
  const execute = async (request) => {
    const result = await client.callTool({ name: broker.name, arguments: request }, { toolDefinition: broker });
    return { isError: result.isError, body: JSON.parse(result.content[0].text) };
  };
  const servers = await execute({ mode: "search", query: "Spotultra API operations" });
  assert.notEqual(servers.isError, true);
  assert.equal(servers.body.items[0].server_id, "spotultra/api-operations");
  const selected = await execute({ mode: "describe", server_id: "spotultra/api-operations", tool: "operation_search" });
  assert.equal(selected.isError, true);
  assert.equal(selected.body.error.code, "corpus_root_unconfigured");
});
