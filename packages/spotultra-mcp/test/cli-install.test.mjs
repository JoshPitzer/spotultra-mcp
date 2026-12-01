import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cliEnvironment, corpusRepository, gitSkip as skip, temporary } from "./corpus-fixture.mjs";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const tenant = "33333333-3333-4333-8333-333333333333";
const exists = (path) => stat(path).then(() => true, () => false);

async function run(args, env, cwd) {
  const { stdout } = await execute(process.execPath, [cli, ...args], { env, cwd, timeout: 60000 });
  return stdout.trim().startsWith("{") ? JSON.parse(stdout) : stdout;
}

async function place(t, profile) {
  const directory = await temporary(t, "spotultra-cli-install-");
  const config = join(directory, "profile.json");
  if (profile !== undefined) await writeFile(config, JSON.stringify(profile));
  return { directory, flags: ["--home", join(directory, "state"), "--config", config], parent: join(directory, "Documents"), data: join(directory, "Documents", settings.data.directory) };
}

test("setup creates the empty catalog folder and the CLI server's user folder, and records the profile's tenant in the tenant file", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const where = await place(t, { authentication: { mode: "own-app", tenant_id: tenant } });
  const env = cliEnvironment({ shippedTo: repo });
  await run(["setup", "--data-home", where.parent, ...where.flags], env, where.directory);
  assert.deepEqual(await readdir(join(where.data, settings.data.catalog_directory)), []);
  assert.ok(await exists(join(where.data, settings.data.user_directory, settings.data.servers_directory, "cli")));
  assert.deepEqual(JSON.parse(await readFile(join(where.data, settings.data.tenant_file), "utf8")), { [settings.data.tenant_key]: tenant });
});

test("a tenant given only for one run is not recorded in the tenant file", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const where = await place(t);
  const env = cliEnvironment({ shippedTo: repo, extra: { [settings.environment.tenant_id]: tenant } });
  await run(["setup", "--data-home", where.parent, ...where.flags], env, where.directory);
  assert.equal(await exists(join(where.data, settings.data.tenant_file)), false);
});

test("CLI catalog diagnostics are explicit and catalog scaffolding does not establish registration", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const where = await place(t);
  const env = cliEnvironment({ shippedTo: repo });
  await run(["setup", "--data-home", where.parent, ...where.flags], env, where.directory);
  const base = await run(["status", ...where.flags], env, where.directory);
  assert.equal("cli" in base, false);
  assert.ok(!base.onboarding.pending.includes("cli"));
  const before = await run(["cli", "status", ...where.flags], env, where.directory);
  assert.equal(before.catalog.ready, false);
  assert.equal(before.registration.state, "unregistered");
  await writeFile(join(where.data, settings.data.catalog_directory, settings.cli_install.scaffold_file), "{}");
  const after = await run(["cli", "status", ...where.flags], env, where.directory);
  assert.equal(after.catalog.ready, true);
  assert.equal(after.registration.state, "unregistered");
  assert.equal(after.catalog.path, join(where.data, settings.data.catalog_directory));
});

test("the setup/cli section prints alone, links to setup/finish, and retains setup and verification guidance", async (t) => {
  const where = await place(t);
  const env = cliEnvironment();
  const section = await run(["onboarding", "setup/cli", ...where.flags], env, where.directory);
  assert.match(section, /\n# setup\/cli\n/u);
  assert.equal((section.match(/^# setup/gmu) ?? []).length, 1);
  assert.match(section, /Adding it later, to an installation that already works\./u);
  assert.match(section, /^Next: `setup\/finish`\.$/mu);
  const whole = await run(["onboarding", ...where.flags], env, where.directory);
  const at = (name) => whole.indexOf(`\n# ${name}\n`);
  assert.ok(at("setup/register-client/other-clients") < at("setup/cli") && at("setup/cli") < at("setup/finish"));
  assert.match(whole.slice(at("setup/register-client"), at("setup/register-client/claude-code")), /Next: `setup\/cli`\./u);
  assert.match(whole.slice(at("setup/sign-in"), at("setup/sign-in-problems")), /otherwise `setup\/cli`\./u);
  const registration = whole.slice(at("setup/register-client"), at("setup/register-client/claude-code"));
  const finish = whole.slice(at("setup/finish"));
  assert.match(registration, /Keep the setup session open through the optional CLI decision and setup/u);
  assert.match(registration, /create a fresh verification sub-session in the chosen MCP client alongside it/u);
  assert.match(registration, /not a subagent/u);
  assert.match(whole, /Do not use `spawn_agent` or `fork_thread`/u);
  assert.match(whole, /rename this setup session exactly `SpotUltra Setup Assistant`/u);
  assert.match(whole, /Walk the user through setup in ordinary chat/u);
  assert.match(whole, /finish the reply with that one clear question/u);
  assert.match(whole, /not `request_user_input`, `request_user_input_async`, or a popup/u);
  assert.match(whole, /use `delete_thread`; do not substitute archiving/u);
  assert.match(finish, /Follow `setup\/rules`, supported host controls and any required explicit named-chat confirmation/u);
  assert.match(finish, /before permanently deleting only this setup's verification chats/u);
  assert.doesNotMatch(finish, /identify that existing sub-session for continued work/u);
  assert.match(whole, /wait for completion, retrieve its results, and continue setup here/u);
  assert.doesNotMatch(registration, /ask the user to open a second session/u);
  assert.match(section, /If they opt in, keep this setup session open through installation and verification/u);
  assert.match(finish, /once the chosen components have been verified or the user has explicitly deferred an unresolved component/u);
  assert.match(finish, /Deliver the summary and handoff before deletion/u);
  assert.match(finish, /If the active setup chat cannot delete itself or deletion is unavailable/u);
  assert.match(finish, /Never delete a user working chat or a pre-existing chat/u);
  assert.equal(await exists(join(where.directory, "state")), false);
  await mkdir(where.parent, { recursive: true });
});

test("setup resolves the private JSON encoding before changing the data home", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const env = cliEnvironment({ shippedTo: repo });
  const where = await place(t, { authentication: { mode: "own-app", tenant_id: tenant } });
  const policy = new URL("../dist/configuration/config.js", import.meta.url).href;
  const main = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
  const preload = join(where.directory, "encoding.mjs");
  async function setup(label) {
    await writeFile(preload, 'import { configurationConfig } from ' + JSON.stringify(policy) + '; configurationConfig.files.decoder_label = ' + JSON.stringify(label) + ';');
    return execute(process.execPath, ["--import", preload, main, "setup", "--data-home", where.parent, ...where.flags], { env, cwd: where.directory, timeout: 60000 });
  }
  await assert.rejects(setup("windows-1252"));
  assert.equal(await exists(where.parent), false);
  const path = join(where.data, settings.data.tenant_file);
  const first = await setup("unicode-1-1-utf-8");
  assert.ok(JSON.parse(first.stdout).corpus);
  assert.ok(await exists(join(where.data, settings.data.corpus_directory, "index.json")));
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { [settings.data.tenant_key]: tenant });
  const before = await stat(path, { bigint: true });
  await setup("unicode-1-1-utf-8");
  const after = await stat(path, { bigint: true });
  assert.deepEqual([after.ino, after.mtimeNs], [before.ino, before.mtimeNs]);
});
