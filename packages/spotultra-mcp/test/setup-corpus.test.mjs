import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { addOperation, cliEnvironment, corpusRepository, emptyRepository, git, gitSkip as skip, shippedRepository, temporary } from "./corpus-fixture.mjs";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const corpus = settings.data.corpus_directory;

async function run(args, env, cwd) {
  try {
    const { stdout } = await execute(process.execPath, [cli, ...args], { env, cwd, timeout: 60000 });
    return { code: 0, reply: JSON.parse(stdout) };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, reply: error.stdout ? JSON.parse(error.stdout) : undefined, stderr: error.stderr };
  }
}

async function place(t) {
  const directory = await temporary(t, "spotultra-setup-corpus-");
  return { directory, state: ["--home", join(directory, "state")], parent: join(directory, "Documents"), data: join(directory, "Documents", settings.data.directory) };
}

const exists = (path) => stat(path).then(() => true, () => false);
const contentOnly = ["enum", "fabric", "index.json", "planning", "power-bi", "servers"];

test("the shipped default corpus repository is the official corpus repository", () => {
  assert.equal(shippedRepository, "https://github.com/JoshPitzer/spotultra-corpus.git");
});

test("a plain setup creates spotultra-data, creates _operations in it and installs the corpus from the shipped default", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const { directory, state, parent, data } = await place(t);
  const env = cliEnvironment({ shippedTo: repo });
  const { code, reply } = await run(["setup", "--data-home", parent, ...state], env, directory);
  assert.equal(code, 0, JSON.stringify(reply));
  assert.equal(reply.data_root, data);
  assert.equal(reply.created, true);
  assert.equal(reply.corpus.state, "installed");
  assert.equal(reply.corpus.repository, shippedRepository);
  assert.equal(reply.corpus.path, join(data, corpus));
  assert.equal(reply.corpus.commit, git(repo, "rev-parse", "HEAD"));
  assert.match(reply.corpus.message, /Restart the MCP client/u);
  assert.deepEqual((await readdir(data)).sort(), [corpus, settings.data.catalog_directory, settings.data.downloads_directory, settings.data.files_directory, settings.data.runs_directory, settings.data.user_directory].sort());
  assert.deepEqual((await readdir(join(data, corpus))).filter((name) => name !== ".git").sort(), contentOnly);
  assert.equal(git(join(data, corpus), "config", "--get", "remote.origin.url"), shippedRepository);
  for (const path of settings.server_directory.corpus) assert.equal(await readFile(join(data, corpus, path), "utf8"), "[]", `${path}: the server list the gateway reads is installed`);
  for (const folder of Object.values(settings.instructions_files.corpus)) assert.deepEqual(await readdir(join(data, corpus, folder, "fixture-server")), [settings.instructions_files.server_file + settings.instructions_files.extension], `${folder}: the instruction pages the gateway reads are installed`);
  const status = await run(["status", ...state], env, directory);
  assert.equal(status.reply.corpus.state, "ready");
  assert.equal(status.reply.corpus.source, settings.corpus.sources.installed);
  assert.equal(status.reply.corpus.root, join(data, corpus));
  assert.equal(status.reply.corpus.repository, shippedRepository);
  assert.equal(status.reply.corpus.commit, reply.corpus.commit);
});

test("setup installs the corpus into an existing spotultra-data that has no _operations and keeps what is there", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const { directory, state, parent, data } = await place(t);
  await mkdir(join(data, settings.data.downloads_directory), { recursive: true });
  await mkdir(join(data, settings.data.user_directory), { recursive: true });
  await writeFile(join(data, settings.data.downloads_directory, "kept.json"), "{\"kept\":true}");
  await writeFile(join(data, settings.data.user_directory, "notes.txt"), "mine");
  const { code, reply } = await run(["setup", "--data-home", parent, ...state], cliEnvironment({ shippedTo: repo }), directory);
  assert.equal(code, 0, JSON.stringify(reply));
  assert.equal(reply.created, false);
  assert.equal(reply.corpus.state, "installed");
  assert.equal(await readFile(join(data, settings.data.downloads_directory, "kept.json"), "utf8"), "{\"kept\":true}");
  assert.equal(await readFile(join(data, settings.data.user_directory, "notes.txt"), "utf8"), "mine");
  assert.deepEqual((await readdir(join(data, corpus))).filter((name) => name !== ".git").sort(), contentOnly);
});

test("an installed corpus is left alone by later setups and moves only with --update-corpus, also when git rewrites the address", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const { directory, state, parent, data } = await place(t);
  const env = cliEnvironment({ shippedTo: repo });
  const first = await run(["setup", "--data-home", parent, ...state], env, directory);
  await addOperation(repo, "onelake", "3");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "onelake");
  const again = await run(["setup", "--data-home", parent, ...state], env, directory);
  assert.equal(again.code, 0);
  assert.equal(again.reply.corpus.state, "left_alone");
  assert.ok(again.reply.corpus.message.includes("corpus check"), again.reply.corpus.message);
  assert.equal(git(join(data, corpus), "rev-parse", "HEAD"), first.reply.corpus.commit);
  const updated = await run(["setup", "--data-home", parent, "--update-corpus", ...state], env, directory);
  assert.equal(updated.code, 0, JSON.stringify(updated.reply));
  assert.equal(updated.reply.corpus.state, "updated");
  assert.equal(updated.reply.corpus.repository, shippedRepository);
  assert.equal(updated.reply.corpus.commit, git(repo, "rev-parse", "HEAD"));
  assert.ok((await readdir(join(data, corpus))).includes("onelake"));
});

test("a repository from the flag, the environment or the profile replaces the shipped default", { skip }, async (t) => {
  const shipped = await corpusRepository(t);
  const other = await corpusRepository(t, { planes: { fabric: ["7"] } });
  const env = cliEnvironment({ shippedTo: shipped });
  const cases = {
    flag: async ({ directory, state, parent }) => run(["setup", "--data-home", parent, "--corpus-repository", other, ...state], env, directory),
    environment: async ({ directory, state, parent }) => run(["setup", "--data-home", parent, ...state], { ...env, [settings.environment.corpus_repository]: other }, directory),
    profile: async ({ directory, state, parent }) => {
      const profile = join(directory, "profile.json");
      await writeFile(profile, JSON.stringify({ corpus_repository: other }));
      return run(["setup", "--data-home", parent, "--config", profile, ...state], env, directory);
    },
  };
  for (const [name, setup] of Object.entries(cases)) {
    const where = await place(t);
    const { code, reply } = await setup(where);
    assert.equal(code, 0, `${name}: ${JSON.stringify(reply)}`);
    assert.equal(reply.corpus.repository, other, name);
    assert.equal(git(join(where.data, corpus), "config", "--get", "remote.origin.url"), other, name);
    assert.ok((await readdir(join(where.data, corpus))).includes("fabric"), name);
    assert.equal((await readdir(join(where.data, corpus))).includes("power-bi"), false, name);
  }
});

test("when the shipped default cannot be reached, setup still creates spotultra-data, says why and what to do, and exits 1", { skip }, async (t) => {
  const { directory, state, parent, data } = await place(t);
  const env = cliEnvironment();
  const { code, reply } = await run(["setup", "--data-home", parent, ...state], env, directory);
  assert.equal(code, 1);
  assert.equal(reply.state, "ready");
  assert.equal(reply.data_root, data);
  assert.equal(reply.corpus.state, "failed");
  assert.equal(reply.corpus.error.code, "corpus_retrieve_failed");
  assert.ok(reply.corpus.error.message.includes(shippedRepository), reply.corpus.error.message);
  assert.ok(reply.corpus.error.message.includes(`setup --data-home ${data}`), reply.corpus.error.message);
  assert.deepEqual((await readdir(data)).sort(), [settings.data.catalog_directory, settings.data.downloads_directory, settings.data.files_directory, settings.data.runs_directory, settings.data.user_directory].sort());
  assert.ok(await exists(join(directory, "state", settings.storage.data_location_file)));
  const status = await run(["status", ...state], env, directory);
  assert.equal(status.reply.data.state, "ready");
  assert.equal(status.reply.corpus.state, "missing");
  assert.ok(status.reply.corpus.next_step.includes(`setup --data-home ${data}`) && status.reply.corpus.next_step.includes(shippedRepository), status.reply.corpus.next_step);
  assert.deepEqual(status.reply.onboarding.pending, ["sign_in"]);
});

test("a shipped default with no commits yet is reported as empty, with spotultra-data set up", { skip }, async (t) => {
  const bare = await emptyRepository(t);
  const { directory, state, parent, data } = await place(t);
  const { code, reply } = await run(["setup", "--data-home", parent, ...state], cliEnvironment({ shippedTo: bare }), directory);
  assert.equal(code, 1);
  assert.equal(reply.state, "ready");
  assert.equal(reply.corpus.error.code, "corpus_empty");
  assert.ok(reply.corpus.error.message.includes(shippedRepository) && reply.corpus.error.message.includes("no commits yet"), reply.corpus.error.message);
  assert.equal(await exists(join(data, corpus)), false);
});

test("a shipped default that needs credentials fails without prompting, with spotultra-data set up", { skip }, async (t) => {
  const server = createServer((request, response) => { response.writeHead(401, { "WWW-Authenticate": "Basic realm=\"corpus\"" }); response.end(); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const { directory, state, parent, data } = await place(t);
  const marker = join(directory, "asked");
  const asker = join(directory, "ask.sh");
  await writeFile(asker, `#!/bin/sh\necho asked >> '${marker}'\nexit 1\n`);
  await chmod(asker, 0o755);
  const env = cliEnvironment({
    shippedTo: `http://127.0.0.1:${server.address().port}/corpus.git`, protocols: "file:http",
    config: { "core.askPass": asker }, extra: { GIT_ASKPASS: asker, SSH_ASKPASS: asker },
  });
  const { code, reply } = await run(["setup", "--data-home", parent, ...state], env, directory);
  assert.equal(code, 1);
  assert.equal(reply.state, "ready");
  assert.equal(reply.corpus.error.code, "corpus_retrieve_failed");
  assert.equal(reply.corpus.error.reason, "access");
  assert.match(reply.corpus.error.message, /never asks for credentials/u);
  assert.equal(await exists(marker), false);
  assert.equal(await exists(join(data, corpus)), false);
});

test("without git, setup still creates spotultra-data and says to install git", { skip }, async (t) => {
  const { directory, state, parent, data } = await place(t);
  const empty = join(directory, "no-tools");
  await mkdir(empty);
  const { code, reply } = await run(["setup", "--data-home", parent, ...state], cliEnvironment({ extra: { PATH: empty } }), directory);
  assert.equal(code, 1);
  assert.equal(reply.state, "ready");
  assert.equal(reply.corpus.error.code, "corpus_git_unavailable");
  assert.ok(reply.corpus.error.message.includes("Install git") && reply.corpus.error.message.includes(`setup --data-home ${data}`), reply.corpus.error.message);
});

async function statusTool(t, env, state, directory) {
  const client = new Client({ name: "corpus-update-status", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, ...state], env, cwd: directory, stderr: "pipe" }));
  const report = JSON.parse((await client.callTool({ name: settings.tools.status.name, arguments: {} })).content[0].text);
  await client.close();
  return report;
}

test("the client model finds out about a corpus update with corpus check, applies it with corpus update and is told what changed", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const { directory, state, parent, data } = await place(t);
  const env = cliEnvironment({ shippedTo: repo });
  const installed = await run(["setup", "--data-home", parent, ...state], env, directory);
  assert.equal(installed.reply.corpus.operations, 2);
  const fresh = await statusTool(t, env, state, directory);
  assert.equal(fresh.corpus.update.update_available, false);
  assert.equal(fresh.corpus.update.check_due, false);
  await addOperation(repo, "onelake", "3");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "onelake");
  const head = git(repo, "rev-parse", "HEAD");
  const check = await run(["corpus", "check", ...state], env, directory);
  assert.equal(check.code, 0, JSON.stringify(check.reply));
  assert.equal(check.reply.state, "update_available");
  assert.equal(check.reply.applicable, true);
  assert.equal(check.reply.available, head);
  assert.equal(check.reply.changes.added, 1);
  assert.equal(git(join(data, corpus), "rev-parse", "HEAD"), installed.reply.corpus.commit);
  const reported = await statusTool(t, env, state, directory);
  assert.equal(reported.corpus.update.update_available, true);
  assert.match(reported.corpus.next_step, /corpus update/u);
  const update = await run(["corpus", "update", ...state], env, directory);
  assert.equal(update.code, 0, JSON.stringify(update.reply));
  assert.equal(update.reply.state, "updated");
  assert.equal(update.reply.previous, installed.reply.corpus.commit);
  assert.equal(update.reply.commit, head);
  assert.match(update.reply.message, /1 operations added, 0 removed, 0 changed and 0 retired/u);
  assert.match(update.reply.message, /MCP client must be restarted/u);
  assert.ok((await readdir(join(data, corpus))).includes("onelake"));
  const after = await run(["status", ...state], env, directory);
  assert.equal(after.reply.corpus.update.update_available, false);
  assert.match(after.reply.corpus.next_step, /up to date/u);
  const again = await run(["corpus", "update", ...state], env, directory);
  assert.equal(again.reply.state, "current");
});

test("corpus check without an installed corpus says how to install it", { skip }, async (t) => {
  const { directory, state } = await place(t);
  const check = await run(["corpus", "check", ...state], cliEnvironment(), directory);
  assert.equal(check.code, 1);
  assert.equal(check.reply.state, "not_installed");
  assert.match(check.reply.message, / setup sets it up and installs the corpus/u);
});

test("a corpus whose rules this build cannot read is reported as plans unavailable, with what still works and the commands to run", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const { directory, state, parent, data } = await place(t);
  const env = cliEnvironment({ shippedTo: repo });
  await run(["setup", "--data-home", parent, ...state], env, directory);
  const rules = join(data, corpus, "planning/value-source-rules.json");
  const { sets: _sets, ...withoutSets } = JSON.parse(await readFile(rules, "utf8"));
  await writeFile(rules, JSON.stringify(withoutSets));
  const status = await run(["status", ...state], env, directory);
  assert.equal(status.reply.corpus.state, "plans_unavailable");
  assert.equal(status.reply.corpus.value_sources.status, "unavailable");
  const next = status.reply.corpus.next_step;
  assert.match(next, /its operations work one at a time: operation_search, operation_describe, operation_form and operation_call/u);
  assert.match(next, /Plans do not work \(operation_plan and operation_run\)/u);
  assert.match(next, /missing key sets/u);
  assert.match(next, / corpus check\. If it finds a newer commit, tell the user, run .* corpus update, and restart the MCP client\./u);
  assert.match(next, /update_available says only what the last check found, and that check was /u);
  assert.match(next, /do not fit each other, and one of the two must be brought up to date/u);
  await writeFile(join(data, corpus, "index.json"), "{");
  const broken = await run(["status", ...state], env, directory);
  assert.equal(broken.reply.corpus.state, "invalid");
  assert.match(broken.reply.corpus.next_step, /cannot be read: .* neither single operations nor plans work/u);
  assert.match(broken.reply.corpus.next_step, / corpus check\./u);
});


test("a corpus promotion filesystem failure is diagnostic, partial, retryable and preserves data", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const { directory, state, parent, data } = await place(t);
  await mkdir(data, { recursive: true });
  await writeFile(join(data, "user-note"), "keep");
  const hook = join(directory, "rename-failure.mjs");
  await writeFile(hook, `import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
const move = fs.rename;
fs.rename = async (from, to) => { if (String(to).endsWith("_operations")) throw Object.assign(new Error("SECRET_DO_NOT_PRINT"), { code: "EPERM", syscall: "rename" }); return move(from, to); };
syncBuiltinESMExports();`);
  const env = cliEnvironment({ shippedTo: repo });
  const failed = await run(["setup", "--data-home", parent, ...state], { ...env, NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` }, directory);
  assert.equal(failed.code, 1, JSON.stringify(failed));
  assert.equal(failed.reply.state, "ready");
  assert.equal(failed.reply.setup_complete, false);
  assert.equal(failed.reply.setup_state, "partial");
  const error = failed.reply.corpus.error;
  assert.equal(error.code, "corpus_filesystem_failed");
  assert.equal(error.filesystem_code, "EPERM");
  assert.equal(error.stage, "promote");
  assert.equal(error.operation, "rename");
  assert.equal(error.target_path, join(data, corpus));
  assert.ok(error.staging_path.startsWith(join(data, settings.corpus.staging_prefix)));
  assert.equal(JSON.stringify(failed).includes("SECRET_DO_NOT_PRINT"), false);
  assert.equal((await readdir(data)).some((name) => name.startsWith(settings.corpus.staging_prefix)), false);
  assert.equal(await readFile(join(data, "user-note"), "utf8"), "keep");
  const recovered = await run(["setup", "--data-home", parent, ...state], env, directory);
  assert.equal(recovered.code, 0, JSON.stringify(recovered));
  assert.equal(recovered.reply.setup_complete, true);
  assert.equal(recovered.reply.setup_state, "complete");
  assert.equal(recovered.reply.corpus.state, "installed");
  assert.equal(await readFile(join(data, "user-note"), "utf8"), "keep");
});


test("cleanup failure does not mask a corpus promotion error", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const { directory, state, parent } = await place(t);
  const hook = join(directory, "cleanup-failure.mjs");
  await writeFile(hook, `import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
const move = fs.rename, remove = fs.rm;
fs.rename = async (from, to) => { if (String(to).endsWith("_operations")) throw Object.assign(new Error("SECRET"), { code: "EPERM", syscall: "rename" }); return move(from, to); };
fs.rm = async (path, options) => { if (String(path).includes(".operations-")) throw Object.assign(new Error("SECRET"), { code: "EACCES", syscall: "rm" }); return remove(path, options); };
syncBuiltinESMExports();`);
  const failed = await run(["setup", "--data-home", parent, ...state], { ...cliEnvironment({ shippedTo: repo }), NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` }, directory);
  assert.equal(failed.code, 1, JSON.stringify(failed));
  const error = failed.reply.corpus.error;
  assert.equal(error.stage, "promote");
  assert.equal(error.filesystem_code, "EPERM");
  assert.equal(error.cleanup_error.stage, "cleanup");
  assert.equal(error.cleanup_error.filesystem_code, "EACCES");
  assert.equal(error.cleanup_error.staging_path, error.staging_path);
  assert.equal(await exists(error.staging_path), true);
  assert.equal(JSON.stringify(failed).includes("SECRET"), false);
});


test("an invalid existing corpus is preserved and cannot be reported as complete setup", { skip }, async (t) => {
  const { directory, state, parent, data } = await place(t);
  await mkdir(join(data, corpus), { recursive: true });
  await writeFile(join(data, corpus, "index.json"), "invalid-user-content");
  const result = await run(["setup", "--data-home", parent, ...state], cliEnvironment(), directory);
  assert.equal(result.code, 1, JSON.stringify(result));
  assert.equal(result.reply.setup_complete, false);
  assert.equal(result.reply.setup_state, "partial");
  assert.equal(await readFile(join(data, corpus, "index.json"), "utf8"), "invalid-user-content");
});
