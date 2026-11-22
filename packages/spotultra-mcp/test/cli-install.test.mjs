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

test("status reports the CLI as optional and not installed until the catalog holds its scaffold file, and never as something to do", { skip }, async (t) => {
  const repo = await corpusRepository(t);
  const where = await place(t);
  const env = cliEnvironment({ shippedTo: repo });
  await run(["setup", "--data-home", where.parent, ...where.flags], env, where.directory);
  const before = await run(["status", ...where.flags], env, where.directory);
  assert.equal(before.cli.installed, false);
  assert.match(before.cli.message, /onboarding setup\/cli/u);
  assert.ok(!before.onboarding.pending.includes("cli"));
  await writeFile(join(where.data, settings.data.catalog_directory, settings.cli_install.scaffold_file), "{}");
  const after = await run(["status", ...where.flags], env, where.directory);
  assert.equal(after.cli.installed, true);
  assert.match(after.cli.message, new RegExp(settings.data.catalog_directory, "u"));
});

test("the setup/cli section prints alone, ends with setup/finish, and the parts that led to setup/finish lead to it", async (t) => {
  const where = await place(t);
  const env = cliEnvironment();
  const section = await run(["onboarding", "setup/cli", ...where.flags], env, where.directory);
  assert.match(section, /\n# setup\/cli\n/u);
  assert.equal((section.match(/^# setup/gmu) ?? []).length, 1);
  assert.match(section, /Adding it later, to an installation that already works\./u);
  assert.match(section, /Next: `setup\/finish`\.\s*$/u);
  const whole = await run(["onboarding", ...where.flags], env, where.directory);
  const at = (name) => whole.indexOf(`\n# ${name}\n`);
  assert.ok(at("setup/register-client/other-clients") < at("setup/cli") && at("setup/cli") < at("setup/finish"));
  assert.match(whole.slice(at("setup/register-client"), at("setup/register-client/claude-code")), /Next: `setup\/cli`\./u);
  assert.match(whole.slice(at("setup/sign-in"), at("setup/sign-in-problems")), /otherwise `setup\/cli`\./u);
  assert.equal(await exists(join(where.directory, "state")), false);
  await mkdir(where.parent, { recursive: true });
});
