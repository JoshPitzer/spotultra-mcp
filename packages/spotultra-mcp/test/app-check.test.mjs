import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cliEnvironment, temporary } from "./corpus-fixture.mjs";
import { launcherFor } from "../dist/shared/launcher.js";

const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const requested = JSON.parse(await readFile(new URL("../config/setup/permissions.json", import.meta.url), "utf8"));
const published = JSON.parse(await readFile(new URL("../data/published-permissions.json", import.meta.url), "utf8"));
const checkConfig = JSON.parse(await readFile(new URL("../config/onboarding/app-check.json", import.meta.url), "utf8"));
const program = launcherFor(settings, await realpath(cli));
const client = "11111111-1111-4111-8111-111111111111";
const unknownResource = "44444444-4444-4444-8444-444444444444";
const app = requested.app;
const api = (key) => requested.apis.find((entry) => entry.key === key);
const idOf = (key, scope) => published.apis.find((entry) => entry.app_id === api(key).app_id).scopes.find((entry) => entry.value === scope).id;
const delegated = (key, scopes) => ({ resourceAppId: api(key).app_id, resourceAccess: scopes.map((scope) => ({ id: idOf(key, scope), type: "Scope" })) });

function compatibleApp() {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    appId: client,
    displayName: app.display_name,
    signInAudience: app.sign_in_audience,
    isFallbackPublicClient: app.is_fallback_public_client,
    publicClient: { redirectUris: app.public_client_redirect_uris },
    web: { redirectUris: app.web_redirect_uris, implicitGrantSettings: { enableIdTokenIssuance: false } },
    passwordCredentials: [],
    keyCredentials: [],
    requiredResourceAccess: requested.apis.filter((entry) => entry.optional === undefined).map((entry) => delegated(entry.key, entry.scopes.user)),
  };
}

async function check(t, args = [], input) {
  const cwd = await temporary(t, "spotultra-app-check-");
  const reply = await new Promise((resolve) => {
    const child = execFile(process.execPath, [cli, ...args, "--home", join(cwd, "state"), "--config", join(cwd, "profile.json")], { env: cliEnvironment(), cwd, timeout: 60000 }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
    child.stdin.end(input);
  });
  assert.deepEqual(await readdir(cwd), []);
  return { ...reply, json: JSON.parse(reply.code === 0 || reply.stdout ? reply.stdout : reply.stderr) };
}

test("app check reports a matching app as compatible from standard input, needing no profile or data", async (t) => {
  const reply = await check(t, ["app", "check"], JSON.stringify(compatibleApp()));
  assert.equal(reply.code, 0);
  assert.equal(reply.json.state, "compatible");
  assert.equal(reply.json.app_id, client);
  assert.equal(reply.json.display_name, app.display_name);
  assert.deepEqual([reply.json.settings_wrong, reply.json.required_missing, reply.json.optional_present, reply.json.unexpected], [[], [], [], []]);
  assert.deepEqual(reply.json.lookup_kinds, Object.fromEntries(Object.keys(api(settings.directory_lookup.permissions).optional).map((kind) => [kind, false])));
  assert.match(reply.json.next, /^The app has the settings and every required permission SpotUltra needs\. Reuse it/u);
  assert.match(reply.json.next, / app consent reads what Microsoft has granted\.$/u);
  assert.ok(reply.json.notes.some((note) => /reads nothing from Microsoft, runs no Azure CLI command/u.test(note)));
});

test("app check reads the same app from --file, and treats unset fallback and web settings as their defaults", async (t) => {
  const directory = await temporary(t, "spotultra-app-check-file-");
  const file = join(directory, "app.json");
  const definition = compatibleApp();
  delete definition.web;
  definition.isFallbackPublicClient = null;
  await writeFile(file, `\ufeff${JSON.stringify(definition)}`);
  const reply = await check(t, ["app", "check", "--file", file]);
  assert.equal(reply.code, 0);
  assert.equal(reply.json.state, "compatible");
  assert.deepEqual(reply.json.settings_wrong, []);
});

test("app check names each wrong setting, each missing required permission, the optional permissions configured and the unexpected ones, and exits 1", async (t) => {
  const definition = compatibleApp();
  const fabric = api("fabric").scopes.user;
  definition.signInAudience = "AzureADMultipleOrgs";
  definition.publicClient.redirectUris = [...app.public_client_redirect_uris, "https://example.invalid/callback"];
  definition.passwordCredentials = [{ keyId: "secret" }];
  definition.requiredResourceAccess = [
    delegated("fabric", [...fabric.slice(1), ...api("fabric").scopes.admin, "Dataset.Read.All"]),
    delegated("storage", api("storage").scopes.user),
    { resourceAppId: api("graph").app_id, resourceAccess: [{ id: idOf("graph", "User.ReadBasic.All"), type: "Scope" }, { id: "66666666-6666-4666-8666-666666666666", type: "Role" }] },
    { resourceAppId: unknownResource, resourceAccess: [{ id: "77777777-7777-4777-8777-777777777777", type: "Scope" }] },
  ];
  const reply = await check(t, ["app", "check"], JSON.stringify(definition));
  assert.equal(reply.code, 1);
  assert.equal(reply.json.state, "incompatible");
  assert.deepEqual(reply.json.settings_wrong, [
    { setting: "sign_in_audience", expected: app.sign_in_audience, found: "AzureADMultipleOrgs" },
    { setting: "public_client_redirect_uris", expected: app.public_client_redirect_uris, found: definition.publicClient.redirectUris },
    { setting: "password_credentials", expected: app.password_credentials, found: 1 },
  ]);
  assert.deepEqual(reply.json.required_missing, [
    { api: "fabric", permission: fabric[0], id: idOf("fabric", fabric[0]) },
    ...["sql", "kusto"].flatMap((key) => api(key).scopes.user.map((scope) => ({ api: key, permission: scope, id: idOf(key, scope) }))),
  ]);
  assert.deepEqual(reply.json.optional_present, [
    ...api("fabric").scopes.admin.map((scope) => ({ api: "fabric", permission: scope, id: idOf("fabric", scope) })),
    { api: "graph", permission: "User.ReadBasic.All", id: idOf("graph", "User.ReadBasic.All") },
  ]);
  assert.deepEqual(reply.json.lookup_kinds, { users: true, groups: false, service_principals: false });
  assert.deepEqual(reply.json.unexpected, [
    { resource_app_id: api("fabric").app_id, id: idOf("fabric", "Dataset.Read.All"), type: "Scope", api: "fabric", permission: "Dataset.Read.All" },
    { resource_app_id: api("graph").app_id, id: "66666666-6666-4666-8666-666666666666", type: "Role", api: "graph" },
    { resource_app_id: unknownResource, id: "77777777-7777-4777-8777-777777777777", type: "Scope" },
  ]);
  assert.match(reply.json.next, /^The app differs from what SpotUltra needs/u);
  assert.match(reply.json.next, / onboarding --section setup\/entra-app\/create shows the commands that add permissions\.$/u);
});

test("unexpected permissions alone leave an app compatible", async (t) => {
  const definition = compatibleApp();
  definition.requiredResourceAccess.push({ resourceAppId: unknownResource, resourceAccess: [{ id: "77777777-7777-4777-8777-777777777777", type: "Scope" }] });
  const reply = await check(t, ["app", "check"], JSON.stringify(definition));
  assert.equal(reply.code, 0);
  assert.equal(reply.json.state, "compatible");
  assert.equal(reply.json.unexpected.length, 1);
});

test("app check refuses input that is not one app's JSON, and --file outside app check", async (t) => {
  const refused = async (args, input) => {
    const reply = await check(t, args, input);
    assert.equal(reply.code, 1);
    return reply.json.error;
  };
  assert.deepEqual(await refused(["app", "check"], JSON.stringify([compatibleApp()])), checkConfig.errors.not_an_app);
  assert.deepEqual(await refused(["app", "check"], JSON.stringify({ displayName: app.display_name })), checkConfig.errors.not_an_app);
  assert.deepEqual(await refused(["app", "check"], "WARNING: not JSON"), checkConfig.errors.unreadable);
  assert.deepEqual(await refused(["app", "check"], ""), checkConfig.errors.unreadable);
  assert.deepEqual(await refused(["app", "check"], " ".repeat(checkConfig.max_bytes + 1)), checkConfig.errors.too_large);
  assert.deepEqual(await refused(["app", "check", "--file", join(await temporary(t, "spotultra-app-check-missing-"), "absent.json")]), checkConfig.errors.unreadable);
  const misplaced = await refused(["app", "requirements", "--file", "app.json"]);
  assert.deepEqual(misplaced, { code: "cli_argument_invalid", message: settings.cli.messages.file_usage.replaceAll("{program}", program) });
});

test("app check --client-id prints the one command that checks that app, with the absolute launcher, and runs nothing", async (t) => {
  const reply = await check(t, ["app", "check", "--client-id", client]);
  const program = launcherFor(settings, await realpath(cli));
  assert.equal(reply.code, 0);
  assert.deepEqual(Object.keys(reply.json), ["state", "client_id", "command", "next"]);
  assert.equal(reply.json.state, "run_command");
  assert.equal(reply.json.client_id, client);
  assert.equal(reply.json.command, `az ad app show --id ${client} -o json | ${program} app check`);
  assert.equal(reply.json.command, checkConfig.command.replace("{client_id}", client).replace("{program}", program));
  assert.doesNotMatch(reply.json.command, /npx/u);
  assert.match(reply.json.next, /^SpotUltra never runs the Azure CLI\./u);
  const piped = await check(t, ["app", "check"], JSON.stringify(compatibleApp()));
  assert.equal(piped.json.state, "compatible");
});

test("app check --client-id refuses an ID that is not a GUID, and --file with it", async (t) => {
  const invalid = await check(t, ["app", "check", "--client-id", "spotultra-mcp"]);
  assert.equal(invalid.code, 1);
  assert.equal(invalid.json.error.code, "configuration_invalid");
  assert.match(invalid.json.error.message, /^The sign-in setting client_id is not valid\./u);
  const both = await check(t, ["app", "check", "--client-id", client, "--file", "app.json"]);
  assert.equal(both.code, 1);
  assert.deepEqual(both.json.error, { code: "cli_argument_invalid", message: settings.cli.messages.file_usage.replaceAll("{program}", program) });
});

test("every compared setting is one of the packaged app settings", () => {
  for (const setting of Object.keys(checkConfig.settings)) assert.ok(Object.hasOwn(app, setting), setting);
});

test("app check appears in help after app consent, and its option among the options", async () => {
  const reply = await new Promise((resolve) => execFile(process.execPath, [cli, "help"], { env: cliEnvironment() }, (error, stdout) => resolve(stdout)));
  assert.match(reply, /^ {2}app consent .*\n {2}app check \[--file <path>\] {2}Compare an existing own Entra app with app requirements\./mu);
  assert.match(reply, /With --client-id <app-id> instead, it prints the one command that reads that app with the Azure CLI and pipes it to app check\./u);
  assert.match(reply, /^ {2}--file <path> {14}app check only: read the app's JSON from this file instead of standard input\.$/mu);
});
