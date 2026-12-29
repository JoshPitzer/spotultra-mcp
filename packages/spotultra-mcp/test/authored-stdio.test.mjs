import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cliEnvironment, corpusRegistry, temporary } from "./corpus-fixture.mjs";
import { connectCli } from "./support/cli.mjs";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));

test("CLI setup provisions namespaces even when the corpus cannot be installed, and stdio discovery stays offline without a corpus", async (t) => {
  const directory = await temporary(t, "spotultra-authored-stdio-");
  const env = cliEnvironment();
  const data = join(directory, "spotultra-data");
  const args = ["--home", join(directory, "state"), "--data-home", data];
  const setup = await run(process.execPath, [cli, "setup", ...args], { env, cwd: directory }).then(() => assert.fail("expected the unreachable corpus to fail setup"), (error) => error);
  assert.equal(setup.code, 1);
  const reply = JSON.parse(setup.stdout);
  assert.equal(reply.data_root, data);
  assert.equal(reply.state, "ready");
  assert.equal(reply.corpus.error.code, "corpus_retrieve_failed");
  const authored = join(data, "user", "servers", "api-operations", "retained.txt");
  await writeFile(authored, "user-owned");
  await run(process.execPath, [cli, "setup", ...args], { env, cwd: directory }).catch((error) => assert.equal(error.code, 1));
  assert.equal(await readFile(authored, "utf8"), "user-owned");
  const client = await connectCli(t, { name: "authored-stdio-client", args, env });
  const broker = (await client.listTools()).tools[0];
  const execute = async (request) => {
    const result = await client.callTool({ name: broker.name, arguments: request }, { toolDefinition: broker });
    return { isError: result.isError, body: JSON.parse(result.content[0].text) };
  };
  const selected = await execute({ server_id: settings.authored_servers["api-operations"].id, tool: "operation_search", arguments: { dimensions: ["list", "refresh", "refresh history", "semantic model", "workspace", null, "user"] } });
  assert.equal(selected.isError, true);
  assert.equal(selected.body.error.code, "corpus_root_unconfigured");
  assert.ok(selected.body.error.message.includes(`setup --data-home ${data}`), selected.body.error.message);
  assert.equal(JSON.parse((await client.callTool({ name: settings.tools.status.name, arguments: {} })).content[0].text).downloads, join(data, "downloads"));
});

test("setup accepts --data-home=<path> or SPOTULTRA_DATA_HOME, names the source, and status confirms it", async (t) => {
  const directory = await temporary(t, "spotultra-authored-source-");
  const env = cliEnvironment({ registry: await corpusRegistry(t) });
  const home = ["--home", join(directory, "state")];
  const flagged = JSON.parse((await run(process.execPath, [cli, "setup", `--data-home=${join(directory, "Flag")}`, ...home], { env, cwd: directory })).stdout);
  assert.equal(flagged.data_root, join(directory, "Flag", "spotultra-data"));
  assert.equal(flagged.source, "--data-home");
  const environment = { ...env, [settings.environment.data_home]: join(directory, "Env") };
  const fromEnvironment = JSON.parse((await run(process.execPath, [cli, "setup", ...home], { env: environment, cwd: directory })).stdout);
  assert.equal(fromEnvironment.data_root, join(directory, "Env", "spotultra-data"));
  assert.equal(fromEnvironment.source, settings.environment.data_home);
  const status = JSON.parse((await run(process.execPath, [cli, "status", ...home], { env, cwd: directory })).stdout);
  assert.equal(status.data.state, "ready");
  assert.equal(status.data.data_root, join(directory, "Env", "spotultra-data"));
  assert.equal(status.data.source, settings.data_messages.recorded_source);
  assert.equal(status.data.recorded_in, join(directory, "state", settings.storage.data_location_file));
  const again = JSON.parse((await run(process.execPath, [cli, "setup", ...home], { env, cwd: directory })).stdout);
  assert.equal(again.data_root, join(directory, "Env", "spotultra-data"));
  assert.equal(again.source, settings.data_messages.recorded_source);
  assert.equal(again.created, false);
});

test("status separates a folder named by SPOTULTRA_DATA_HOME that was never created from a recorded folder that is gone", async (t) => {
  const directory = await temporary(t, "spotultra-authored-absent-");
  const env = cliEnvironment({ registry: await corpusRegistry(t) });
  const home = ["--home", join(directory, "state")];
  const other = join(directory, "Other", "spotultra-data");
  const named = JSON.parse((await run(process.execPath, [cli, "status", ...home], { env: { ...env, [settings.environment.data_home]: join(directory, "Other") }, cwd: directory })).stdout);
  assert.equal(named.data.state, "not_created");
  assert.equal(named.data.source, settings.environment.data_home);
  assert.ok(named.data.next_step.includes(other));
  assert.ok(named.data.next_step.includes(settings.environment.data_home));
  assert.ok(!named.data.next_step.includes("no longer exists"));
  const data = join(directory, "Chosen", "spotultra-data");
  await run(process.execPath, [cli, "setup", "--data-home", data, ...home], { env, cwd: directory });
  await rm(data, { recursive: true });
  const gone = JSON.parse((await run(process.execPath, [cli, "status", ...home], { env, cwd: directory })).stdout);
  assert.equal(gone.data.state, "missing");
  assert.equal(gone.data.source, settings.data_messages.recorded_source);
  assert.ok(gone.data.next_step.includes("no longer exists"));
  const client = await connectCli(t, { name: "authored-missing-client", args: home, env });
  const report = JSON.parse((await client.callTool({ name: settings.tools.status.name, arguments: {} })).content[0].text);
  assert.equal(report.data_state, "missing");
  assert.equal(report.to_do[0].pending, "data");
  const refused = JSON.parse((await client.callTool({ name: settings.tool.name, arguments: { server_id: settings.authored_servers["api-operations"].id, tool: "operation_search", arguments: { dimensions: ["list", "refresh", "refresh history", "semantic model", "workspace", null, "user"] } } })).content[0].text);
  assert.equal(refused.error.code, "data_folder_required");
  assert.ok(refused.error.message.includes(data));
  const live = JSON.parse((await client.callTool({ name: settings.tools.instructions.name, arguments: { mode: "servers", source: "live", server_id: settings.authored_servers["api-operations"].id } })).content[0].text);
  assert.deepEqual(live, refused);
});

test("a file in the way under SPOTULTRA_DATA_HOME names the variable, not the flag", async (t) => {
  const directory = await temporary(t, "spotultra-authored-file-");
  const env = cliEnvironment();
  const file = join(directory, "afile");
  await writeFile(file, "");
  const failure = await run(process.execPath, [cli, "setup", "--home", join(directory, "state")], { env: { ...env, [settings.environment.data_home]: file }, cwd: directory }).then(() => assert.fail("expected failure"), (error) => error);
  const reply = JSON.parse(failure.stderr);
  assert.equal(reply.error.code, "data_path_not_directory");
  assert.ok(reply.error.message.includes(settings.environment.data_home));
  assert.ok(!reply.error.message.includes("--data-home"));
});
