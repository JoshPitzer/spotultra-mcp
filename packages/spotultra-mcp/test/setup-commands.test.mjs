import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cliEnvironment, temporary } from "./corpus-fixture.mjs";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const requested = JSON.parse(await readFile(new URL("../config/setup/permissions.json", import.meta.url), "utf8"));
const tenant = "33333333-3333-4333-8333-333333333333";
const earlier = "22222222-2222-4222-8222-222222222222";
const client = "11111111-1111-4111-8111-111111111111";
const exists = (path) => stat(path).then(() => true, () => false);

async function run(args, env, cwd) {
  try {
    const { stdout, stderr } = await execute(process.execPath, [cli, ...args], { env, cwd, timeout: 60000 });
    return { code: 0, stdout: stdout.trim().startsWith("{") ? JSON.parse(stdout) : stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout, stderr: error.stderr.trim().startsWith("{") ? JSON.parse(error.stderr) : error.stderr };
  }
}

async function place(t, profile) {
  const directory = await temporary(t, "spotultra-setup-commands-");
  const config = join(directory, "profile.json");
  if (profile !== undefined) await writeFile(config, JSON.stringify(profile));
  return { directory, config, flags: ["--home", join(directory, "state"), "--config", config], parent: join(directory, "Documents"), data: join(directory, "Documents", settings.data.directory) };
}

test("tenant set saves only the tenant, keeps the rest of the profile and reports the tenant it replaced", async (t) => {
  const where = await place(t, { authentication: { mode: "own-app", client_id: client, tenant_id: earlier, directory_lookup: ["users"] }, corpus_root: "/elsewhere" });
  const reply = await run(["tenant", "set", "--tenant", tenant, ...where.flags], cliEnvironment(), where.directory);
  assert.equal(reply.code, 0);
  assert.equal(reply.stdout.state, "saved");
  assert.equal(reply.stdout.tenant_id, tenant);
  assert.equal(reply.stdout.previous_tenant_id, earlier);
  assert.equal(reply.stdout.profile, where.config);
  assert.equal("warning" in reply.stdout, false);
  assert.deepEqual(JSON.parse(await readFile(where.config, "utf8")), { authentication: { mode: "own-app", client_id: client, tenant_id: tenant, directory_lookup: ["users"] }, corpus_root: "/elsewhere" });
});

test("tenant set creates a missing profile, saves no default sign-in mode, and status then shows the tenant", async (t) => {
  const where = await place(t);
  const reply = await run(["tenant", "set", "--tenant", tenant, ...where.flags], cliEnvironment(), where.directory);
  assert.equal(reply.code, 0);
  assert.equal("previous_tenant_id" in reply.stdout, false);
  assert.deepEqual(JSON.parse(await readFile(where.config, "utf8")), { authentication: { tenant_id: tenant } });
  const status = await run(["status", ...where.flags], cliEnvironment(), where.directory);
  assert.equal(status.stdout.sign_in.tenant_id, tenant);
});

test("tenant set records the tenant in a ready data folder for the CLI, and not in a folder that is not there", async (t) => {
  const where = await place(t);
  await run(["tenant", "set", "--tenant", tenant, "--data-home", where.parent, ...where.flags], cliEnvironment(), where.directory);
  assert.equal(await exists(join(where.data, settings.data.tenant_file)), false);
  await mkdir(where.data, { recursive: true });
  await run(["tenant", "set", "--tenant", tenant, "--data-home", where.parent, ...where.flags], cliEnvironment(), where.directory);
  assert.deepEqual(JSON.parse(await readFile(join(where.data, settings.data.tenant_file), "utf8")), { [settings.data.tenant_key]: tenant });
});

test("tenant set warns when the environment overrides the saved tenant", async (t) => {
  const where = await place(t);
  const env = cliEnvironment({ extra: { [settings.environment.tenant_id]: earlier } });
  const reply = await run(["tenant", "set", "--tenant", tenant, ...where.flags], env, where.directory);
  assert.equal(reply.code, 0);
  assert.match(reply.stdout.warning, new RegExp(`${settings.environment.tenant_id} is set and overrides the saved tenant`, "u"));
});

test("tenant set needs --tenant, refuses sign-in options and a tenant that is not a GUID, and then leaves the profile alone", async (t) => {
  const where = await place(t, { authentication: { tenant_id: earlier } });
  for (const args of [["tenant", "set"], ["tenant", "set", "--tenant", tenant, "--client-id", client], ["tenant", "set", "--tenant", tenant, "--auth-mode", "microsoft-cli"]]) {
    const reply = await run([...args, ...where.flags], cliEnvironment(), where.directory);
    assert.equal(reply.code, 1);
    assert.equal(reply.stderr.error.code, "cli_argument_invalid");
    assert.match(reply.stderr.error.message, /tenant set needs --tenant <tenant-id>/u);
  }
  const invalid = await run(["tenant", "set", "--tenant", "contoso.com", ...where.flags], cliEnvironment(), where.directory);
  assert.equal(invalid.code, 1);
  assert.deepEqual(JSON.parse(await readFile(where.config, "utf8")), { authentication: { tenant_id: earlier } });
});

test("app requirements prints the shipped app settings and every permission with its consent class, needing no profile or data", async (t) => {
  const where = await place(t);
  const reply = await run(["app", "requirements", ...where.flags], cliEnvironment(), where.directory);
  assert.equal(reply.code, 0);
  assert.deepEqual(reply.stdout.app, requested.app);
  assert.equal(reply.stdout.app.sign_in_audience, "AzureADMyOrg");
  assert.deepEqual(reply.stdout.app.public_client_redirect_uris, ["http://localhost"]);
  assert.equal(reply.stdout.app.password_credentials + reply.stdout.app.key_credentials, 0);
  assert.deepEqual(reply.stdout.permissions.map((entry) => entry.api), requested.apis.map((api) => api.key));
  for (const api of requested.apis) {
    const entry = reply.stdout.permissions.find((item) => item.api === api.key);
    assert.equal(entry.resource_app_id, api.app_id);
    assert.equal(entry.name, api.name);
    for (const [consent, scopes] of Object.entries(api.scopes)) for (const scope of scopes) assert.equal(entry.consent[scope], consent);
    if (api.optional === undefined) {
      assert.deepEqual(entry.required, api.scopes.user);
      assert.deepEqual(entry.optional, api.scopes.admin);
    } else {
      assert.deepEqual(entry.required, []);
      assert.deepEqual(entry.optional_kinds, api.optional);
    }
  }
  assert.ok(reply.stdout.notes.some((note) => /reads nothing from Microsoft/u.test(note)));
  assert.equal(await exists(join(where.directory, "state")), false);
  assert.equal(await exists(where.config), false);
});

test("app requirements and tenant set appear in help", async (t) => {
  const where = await place(t);
  const reply = await run(["help"], cliEnvironment(), where.directory);
  assert.match(reply.stdout, /^ {2}tenant set --tenant <id> {3}/mu);
  assert.match(reply.stdout, /^ {2}app requirements {11}/mu);
});
