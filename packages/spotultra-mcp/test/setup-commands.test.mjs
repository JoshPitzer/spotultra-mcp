import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cliEnvironment, temporary } from "./corpus-fixture.mjs";
import { everySection } from "./setup-guidance.mjs";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const requested = JSON.parse(await readFile(new URL("../config/setup/permissions.json", import.meta.url), "utf8"));
const published = JSON.parse(await readFile(new URL("../data/published-permissions.json", import.meta.url), "utf8"));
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

test("tenant set with a different tenant removes the old tenant's app ID, keeps the rest of the profile and says auth login needs a new app", async (t) => {
  const where = await place(t, { authentication: { mode: "own-app", client_id: client, tenant_id: earlier, directory_lookup: ["users"] }, corpus_root: "/elsewhere" });
  const reply = await run(["tenant", "set", "--tenant", tenant, ...where.flags], cliEnvironment(), where.directory);
  assert.equal(reply.code, 0);
  assert.equal(reply.stdout.state, "saved");
  assert.equal(reply.stdout.tenant_id, tenant);
  assert.equal(reply.stdout.previous_tenant_id, earlier);
  assert.equal(reply.stdout.removed_client_id, client);
  assert.equal(reply.stdout.profile, where.config);
  assert.match(reply.stdout.next, new RegExp(`saved app ID ${client} belonged to the previous tenant and was removed: pass --client-id`, "u"));
  assert.deepEqual(JSON.parse(await readFile(where.config, "utf8")), { authentication: { mode: "own-app", tenant_id: tenant, directory_lookup: ["users"] }, corpus_root: "/elsewhere" });
  const status = await run(["status", ...where.flags], cliEnvironment(), where.directory);
  assert.equal(status.stdout.sign_in.tenant_id, tenant);
});

test("tenant set with the same tenant in other letter case keeps the app ID and reports no change of tenant", async (t) => {
  const where = await place(t, { authentication: { client_id: client, tenant_id: tenant } });
  const reply = await run(["tenant", "set", "--tenant", tenant.toUpperCase(), ...where.flags], cliEnvironment(), where.directory);
  assert.equal(reply.code, 0);
  assert.equal("previous_tenant_id" in reply.stdout, false);
  assert.equal("removed_client_id" in reply.stdout, false);
  assert.equal(reply.stdout.next, "Run status and confirm sign_in.tenant_id shows this tenant. auth login now uses it without --tenant.");
  assert.deepEqual(JSON.parse(await readFile(where.config, "utf8")), { authentication: { client_id: client, tenant_id: tenant.toUpperCase() } });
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

test("tenant set records the tenant in a ready data folder for the CLI, and says so when the folder is not there", async (t) => {
  const where = await place(t);
  const record = join(where.data, settings.data.tenant_file);
  const missing = await run(["tenant", "set", "--tenant", tenant, "--data-home", where.parent, ...where.flags], cliEnvironment(), where.directory);
  assert.equal(await exists(record), false);
  assert.equal("recorded_for_cli" in missing.stdout, false);
  assert.deepEqual(missing.stdout.warnings, [`${settings.data.directory} is not ready, so the tenant was not recorded there for the CLI. setup records it once the folder exists.`]);
  await mkdir(where.data, { recursive: true });
  const ready = await run(["tenant", "set", "--tenant", tenant, "--data-home", where.parent, ...where.flags], cliEnvironment(), where.directory);
  assert.equal(ready.stdout.recorded_for_cli, record);
  assert.equal("warnings" in ready.stdout, false);
  assert.deepEqual(JSON.parse(await readFile(record, "utf8")), { [settings.data.tenant_key]: tenant });
});

test("tenant set warns when the environment overrides the saved tenant", async (t) => {
  const where = await place(t);
  const env = cliEnvironment({ extra: { [settings.environment.tenant_id]: earlier } });
  const reply = await run(["tenant", "set", "--tenant", tenant, ...where.flags], env, where.directory);
  assert.equal(reply.code, 0);
  assert.ok(reply.stdout.warnings.some((warning) => warning === `${settings.environment.tenant_id} is set and overrides the saved tenant until it is removed.`));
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
  assert.equal(invalid.stderr.error.code, "configuration_invalid");
  assert.match(invalid.stderr.error.message, /^The sign-in setting tenant_id is not valid\. Tenant and app IDs are GUIDs: a tenant domain name is not accepted/u);
  assert.deepEqual(JSON.parse(await readFile(where.config, "utf8")), { authentication: { tenant_id: earlier } });
});

test("app requirements prints the shipped app settings and every permission with its consent class and ID, needing no profile or data", async (t) => {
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
    const ids = new Map(published.apis.find((source) => source.app_id === api.app_id).scopes.map((scope) => [scope.value, scope.id]));
    for (const [consent, scopes] of Object.entries(api.scopes)) {
      for (const scope of scopes) {
        assert.equal(entry.consent[scope], consent);
        assert.match(entry.ids[scope], /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
        assert.equal(entry.ids[scope], ids.get(scope));
      }
    }
    assert.deepEqual(Object.keys(entry.ids).sort(), Object.keys(entry.consent).sort());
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

test("the setup pages take the app's name, audience, redirect and credentials from the packaged app settings", async () => {
  const reply = { stdout: await everySection(cli) };
  const app = requested.app;
  assert.ok(reply.stdout.includes(`az ad app create --display-name ${app.display_name} --sign-in-audience ${app.sign_in_audience} --public-client-redirect-uris ${app.public_client_redirect_uris.join(" ")} --is-fallback-public-client ${app.is_fallback_public_client} `));
  assert.ok(reply.stdout.includes(`Expect \`signInAudience\` \`${app.sign_in_audience}\`, \`publicClientRedirectUris\` \`${JSON.stringify(app.public_client_redirect_uris)}\`, \`isFallbackPublicClient\` \`${app.is_fallback_public_client}\`, \`webRedirects\` \`${JSON.stringify(app.web_redirect_uris)}\`, \`secrets\` \`${app.password_credentials}\` and \`certs\` \`${app.key_credentials}\``));
  assert.ok(reply.stdout.includes(`az ad app list --display-name ${app.display_name} `));
  assert.ok(reply.stdout.includes(`app registration named \`${app.display_name}\` in the user's own tenant`));
  assert.ok(reply.stdout.includes(`a single-tenant public client with redirect \`${app.public_client_redirect_uris.join(" ")}\``));
  assert.equal(/\{app_[a-z_]+\}/u.test(reply.stdout), false);
});

test("the CLI setup asks a sandboxed Claude Code to allow writes to the CLI settings folder as well as the data folder", async (t) => {
  const where = await place(t);
  const reply = await run(["onboarding", "--section", "setup/cli", ...where.flags], cliEnvironment(), where.directory);
  assert.match(reply.stdout, /doctor --json` to find that file: `checks\.data_folder\.settings` names it/u);
  assert.match(reply.stdout, /write to the resolved SpotUltra data root and to the CLI settings folder/u);
  assert.match(reply.stdout, /add both folders to `sandbox\.filesystem\.allowWrite`/u);
  assert.match(reply.stdout, /request the one resolved `data\.data_root` directory, including its contents, and the CLI settings folder from item 5/u);
});
