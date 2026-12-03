import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { cliEnvironment, corpusRepository, gitSkip as skip, temporary } from "./corpus-fixture.mjs";
import { everySection } from "./setup-guidance.mjs";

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

test("the setup/cli section prints alone, links to setup/verify, and retains setup and verification guidance", async (t) => {
  const where = await place(t);
  const env = cliEnvironment();
  const section = await run(["onboarding", "--section", "setup/cli", ...where.flags], env, where.directory);
  assert.match(section, /\n# setup\/cli\n/u);
  assert.equal((section.match(/^# setup/gmu) ?? []).length, 1);
  assert.match(section, /Adding it later, to an installation that already works\./u);
  assert.match(section, /^Next: `setup\/verify`\.$/mu);
  const whole = await everySection(cli);
  const at = (name) => whole.indexOf(`\n# ${name}\n`);
  assert.ok(at("setup/register-client/other-clients") < at("setup/cli") && at("setup/cli") < at("setup/verify") && at("setup/verify") < at("setup/finish"));
  assert.match(whole.slice(at("setup/register-client"), at("setup/register-client/claude-code")), /Next: `setup\/cli`\./u);
  assert.match(whole.slice(at("setup/sign-in"), at("setup/sign-in-problems")), /otherwise `setup\/cli`\./u);
  const registration = whole.slice(at("setup/register-client"), at("setup/register-client/claude-code"));
  const finish = whole.slice(at("setup/finish"));
  assert.match(registration, /Keep the setup session open through the optional CLI decision and setup/u);
  assert.match(registration, /`setup\/verify` checks that, last, in a fresh verification session/u);
  assert.match(whole, /not a subagent/u);
  assert.match(whole, /Do not use `spawn_agent` or `fork_thread`/u);
  assert.match(whole, /rename this setup session exactly `SpotUltra Setup Assistant`/u);
  assert.match(whole, /Walk the user through setup in ordinary chat/u);
  assert.match(whole, /finish the reply with that one clear question/u);
  assert.match(whole, /not `request_user_input`, `request_user_input_async`, or a popup/u);
  assert.match(whole, /archive that sub-session using the host's supported archive tool\. The installation request is the person's agreement to archive the verification chats this setup created, so do not ask in chat/u);
  assert.match(whole, /`start_session` and `initiation: "user_asked"`/u);
  assert.doesNotMatch(whole, /so it needs no confirmation/u);
  assert.match(whole, /session-archive tool \(`archive_session`\)/u);
  assert.match(whole, /Do not permanently delete a verification sub-session/u);
  assert.doesNotMatch(whole, /delete_thread|delete_session/u);
  assert.match(finish, /Then archive only this setup's verification chats, without asking in chat, as `setup\/rules` describes; the host's own approval card, if it shows one, is the only confirmation\. Do not permanently delete them/u);
  assert.match(whole, /One plain sentence per step\.\*\* For each step, tell the user in one sentence of plain, everyday English/u);
  assert.match(whole, /the installation request covers opening Microsoft sign-in once the sign-in option is chosen, adding SpotUltra to the client, and starting and archiving the verification chat/u);
  const signIn = whole.slice(at("setup/sign-in"), at("setup/sign-in-problems"));
  const verify = whole.slice(at("setup/verify"), at("setup/finish"));
  assert.match(signIn, /Open sign-in without asking: choosing the sign-in option already approved this step/u);
  assert.match(registration, /Do not ask before registering: the installation request covers it/u);
  assert.match(registration, /Register it in the MCP client you are running in, at user scope, without asking/u);
  assert.match(verify, /\*\*Do not ask\.\*\* The installation request covers the temporary verification chat/u);
  assert.doesNotMatch(whole, /Are you ready for me to open it|May I start it|for permission to add this one entry|ask the user before creating it/u);
  assert.match(whole, /Only if the host refuses to create it, ask in one short question/u);
  assert.doesNotMatch(whole, /Ask first only when the host itself requires/u);
  assert.match(whole.slice(at("setup/sign-in-option"), at("setup/entra-app")), /\*\*No app exists and the user may create one:\*\* do not ask here\./u);
  assert.doesNotMatch(whole, /Should I set one up\?|Azure CLI identity for now\?/u);
  assert.match(whole, /When the user picked an organization from the list you showed, that choice is the confirmation: do not ask again\./u);
  assert.doesNotMatch(whole, /Power BI tenant they want|ask them to confirm this is the tenant they mean/u);
  assert.doesNotMatch(finish, /identify that existing sub-session for continued work/u);
  assert.match(whole, /wait for completion, retrieve its results, and continue setup here/u);
  assert.doesNotMatch(registration, /ask the user to open a second session/u);
  assert.match(section, /If they opt in, keep this setup session open through installation, registration and `setup\/verify`/u);
  assert.match(finish, /once the chosen components have been verified or the user has explicitly deferred an unresolved component/u);
  assert.match(finish, /Send it after the summary and after the verification chats are archived, and put nothing after it/u);
  assert.match(finish, /its first sentence\.\*\* When every chosen component is verified, say \*\*“SpotUltra setup is complete\.”\*\*/u);
  assert.match(finish, /Never say complete while a chosen component is unresolved/u);
  assert.match(finish, /Tell the person directly to delete this \*\*SpotUltra Setup Assistant\*\* chat now/u);
  assert.match(finish, /nothing depends on this chat/u);
  assert.match(finish, /Preserve all pre-existing and user working chats/u);
  assert.doesNotMatch(finish, /keeping this setup chat is not required|can delete this temporary setup chat/u);
  assert.ok(finish.trimEnd().endsWith("To start working with SpotUltra, open a new chat and describe the model or report you want to work on."));
  assert.equal(await exists(join(where.directory, "state")), false);
  await mkdir(where.parent, { recursive: true });
});

test("setup guidance points at the supported commands and verifies last, never hand-editing or probing internals", async () => {
  const whole = await everySection(cli);
  const at = (name) => whole.indexOf(`\n# ${name}\n`);
  const part = (name, next) => whole.slice(at(name), at(next));
  for (const name of ["setup/data-folder", "setup/sign-in", "setup/register-client", "setup/cli", "setup/verify", "setup/finish"]) assert.ok(at(name) > 0, name);
  assert.ok(at("setup/data-folder") < at("setup/sign-in") && at("setup/sign-in") < at("setup/register-client") && at("setup/register-client") < at("setup/cli") && at("setup/cli") < at("setup/verify"));
  assert.doesNotMatch(whole, /run_unknown|from spotultra\.exchange|settings\.yaml|YAML writer|Create the file if it does not exist/u);
  assert.match(part("setup/tenant", "setup/sign-in-option"), / tenant set --tenant <tenant-id>\n/u);
  assert.match(part("setup/tenant", "setup/sign-in-option"), /Do not edit the profile yourself/u);
  assert.match(part("setup/tenant", "setup/sign-in-option"), /^Next: `setup\/entra-app\/check-rights`, now, before the sign-in question\./mu);
  assert.match(part("setup/sign-in-option", "setup/entra-app"), /Base the question on the results of `setup\/entra-app\/check-rights`/u);
  assert.doesNotMatch(whole, /\b0\.1\.\d|AADSTS70011/u);
  assert.ok(at("setup/tenant") < at("setup/entra-app/check-rights") && at("setup/entra-app/check-rights") < at("setup/sign-in-option"));
  const rights = part("setup/entra-app/check-rights", "setup/sign-in-option");
  assert.match(rights, /^Run this right after the tenant is confirmed and before the sign-in question \(`setup\/sign-in-option`\)/mu);
  assert.match(rights, /^Keep the result for `setup\/sign-in-option`, which comes next whatever it is/mu);
  assert.match(rights, /^Next: `setup\/sign-in-option`\.$/mu);
  assert.doesNotMatch(rights, /continue with `setup\/entra-app\/directory-lookup`|return to `setup\/sign-in-option`/u);
  assert.match(rights, /az ad app show --id <APP_ID> -o json \| [^\n]+ app check\n/u);
  assert.match(rights, /`[^`]+ app check --client-id <APP_ID>` prints that command for the app, ready to run; it runs nothing itself/u);
  assert.match(rights, / app check` compares the app's JSON with the settings and permissions `[^`]+ app requirements` prints/u);
  assert.doesNotMatch(rights, /requiredResourceAccess|match those IDs to names/u);
  assert.match(part("setup/cli", "setup/verify"), /catalog init --data-root "<data\.data_root>" --json/u);
  assert.match(part("setup/cli", "setup/verify"), /Do not edit the CLI's settings file yourself/u);
  for (const [name, next] of [["setup", "setup/rules"], ["setup/sign-in", "setup/sign-in-problems"], ["setup/register-client", "setup/register-client/claude-code"], ["setup/cli", "setup/verify"]]) {
    const text = part(name, next);
    assert.doesNotMatch(text.replace(/Do not call (the )?`spotultra_status`( tool)?/gu, ""), /call (the )?`spotultra_status`/u, name);
  }
  const verify = part("setup/verify", "setup/finish");
  assert.match(verify, /This is the only verification session/u);
  assert.match(verify, /Call the spotultra_status tool/u);
  assert.match(verify, /" doctor --json/u);
  assert.match(verify, /" connections --tenant --json/u);
  assert.match(verify, /`doctor` does not replace it/u);
  assert.match(verify, /^Next: `setup\/finish`\.$/mu);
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
    return execute(process.execPath, ["--import", pathToFileURL(preload).href, main, "setup", "--data-home", where.parent, ...where.flags], { env, cwd: where.directory, timeout: 60000 });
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
