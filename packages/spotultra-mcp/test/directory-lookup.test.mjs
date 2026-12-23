import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { cliEnvironment } from "./corpus-fixture.mjs";
import { everySection } from "./setup-guidance.mjs";
import { signInSettings } from "../dist/configuration/sign-in.js";
import { lookupKinds, permissionApis } from "../dist/configuration/permissions.js";
import { permissionValues } from "../dist/onboarding/values.js";
import { lookupScopes } from "../dist/credentials/policy.js";
import { directoryLookup } from "../dist/onboarding/collector.js";
import { launcherFor } from "../dist/shared/launcher.js";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const permissions = JSON.parse(await readFile(new URL("../config/setup/permissions.json", import.meta.url), "utf8"));
const apis = permissionApis(permissions);
const lookup = settings.directory_lookup;
const graph = apis.find((api) => api.key === lookup.permissions);
const audience = settings.sign_in_scopes.modes["own-app"][lookup.resource].audience;
const named = (scope) => `${audience}${settings.sign_in_scopes.separator}${scope}`;
const required = Object.keys(settings.authentication.resources).filter((resource) => settings.authentication.resources[resource].optional !== true);

async function isolated(t) {
  const home = await mkdtemp(join(tmpdir(), "spotultra-lookup-regression-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return { home, env: cliEnvironment(), flags: ["--home", home, "--config", join(home, "profile.json")] };
}

function configuration(mode, chosen) {
  return {
    settings, entry_path: cli, authentication: { mode, ...(chosen === undefined ? {} : { directory_lookup: chosen }) },
    sign_in: signInSettings(settings, mode, apis, chosen ?? []), lookup_kinds: lookupKinds(apis, lookup.permissions),
  };
}

test("the directory lookup permissions are optional: they are not counted with the permissions every app gets", () => {
  const values = permissionValues(apis);
  const always = apis.filter((api) => api.optional === undefined);
  assert.equal(values.user_permission_count, String(always.reduce((sum, api) => sum + api.scopes.user.length, 0)));
  assert.equal(values.permission_count, String(always.reduce((sum, api) => sum + api.scopes.user.length + api.scopes.admin.length, 0)));
  assert.equal(values.graph_count, String(graph.scopes.user.length + graph.scopes.admin.length));
  assert.equal(values.graph_users_names, "`User.ReadBasic.All`");
  assert.equal(values.graph_kinds, "users,groups,service_principals");
});

test("a sign-in without the lookup has no Graph resource and asks consent for no Graph permission", () => {
  const signIn = signInSettings(settings, "own-app", apis, []);
  assert.deepEqual(Object.keys(signIn.settings.resources), required);
  assert.equal(signIn.consent_scopes.some((scope) => scope.startsWith(audience)), false);
});

test("a chosen kind a user can approve is asked for by name, and Graph is never part of the first consent prompt", () => {
  const signIn = signInSettings(settings, "own-app", apis, ["users", "groups", "service_principals"]);
  assert.deepEqual(signIn.settings.resources[lookup.resource], { scopes: graph.scopes.user.map(named), optional: true });
  assert.equal(signIn.consent_scopes.some((scope) => scope.startsWith(audience)), false);
  for (const scope of graph.scopes.admin) assert.equal(JSON.stringify(signIn).includes(scope), false);
});

test("kinds that only an administrator can approve are never asked for by name", () => {
  const signIn = signInSettings(settings, "own-app", apis, ["groups", "service_principals"]);
  assert.deepEqual(signIn.settings.resources[lookup.resource], { scopes: settings.authentication.resources[lookup.resource].scopes, optional: true });
});

test("the Microsoft CLI identity is never signed in to Graph, whatever was chosen", () => {
  assert.deepEqual(Object.keys(signInSettings(settings, "microsoft-cli", apis, ["users"]).settings.resources), required);
});

test("status reports the lookup as not enabled when it was not chosen, and says how to enable it", () => {
  const report = directoryLookup(configuration("own-app"), { optional_resources: {} });
  assert.equal(report.enabled, false);
  assert.deepEqual(report.kinds, { users: false, groups: false, service_principals: false });
  assert.deepEqual(report.chosen, []);
  assert.match(report.message, /not enabled: it is optional and was not chosen/u);
  assert.match(report.message, /setup\/entra-app\/directory-lookup/u);
});

test("status reports each kind as enabled only when it was chosen and Microsoft granted its permission", () => {
  const granted = { optional_resources: { [lookup.resource]: [named("User.ReadBasic.All"), "openid"] } };
  const users = directoryLookup(configuration("own-app", ["users"]), granted);
  assert.deepEqual([users.enabled, users.kinds], [true, { users: true, groups: false, service_principals: false }]);
  assert.match(users.message, /enabled for: users/u);
  const two = directoryLookup(configuration("own-app", ["users", "groups"]), granted);
  assert.deepEqual([two.enabled, two.kinds, two.chosen], [true, { users: true, groups: false, service_principals: false }, ["users", "groups"]]);
  assert.match(two.message, /chosen for users, groups, and Microsoft has granted it for users/u);
  assert.match(two.message, /directory_lookup\.kinds of .+ status\./u);
  assert.doesNotMatch(two.message, /version/u);
  const none = directoryLookup(configuration("own-app", ["groups"]), { optional_resources: {} });
  assert.equal(none.enabled, false);
  assert.match(none.message, /granted it for none of them/u);
  const unchosen = directoryLookup(configuration("own-app", ["users"]), { optional_resources: { [lookup.resource]: ["GroupMember.Read.All"] } });
  assert.deepEqual(unchosen.kinds, { users: false, groups: false, service_principals: false });
});

test("only the permissions of the chosen kinds enable a lookup, whatever else Microsoft granted", () => {
  const granted = [named("User.ReadBasic.All"), named("GroupMember.Read.All"), "Directory.Read.All", "openid"];
  assert.deepEqual(lookupScopes(configuration("own-app", ["users"]), granted), [named("User.ReadBasic.All")]);
  assert.deepEqual(lookupScopes(configuration("own-app", ["users", "groups"]), granted), [named("User.ReadBasic.All"), named("GroupMember.Read.All")]);
  assert.deepEqual(lookupScopes(configuration("own-app", []), granted), []);
  assert.deepEqual(lookupScopes(configuration("own-app"), granted), []);
  assert.deepEqual(lookupScopes(configuration("microsoft-cli", ["users"]), granted), []);
  assert.deepEqual(lookupScopes(configuration("own-app", ["users"]), undefined), []);
});

test("status reports the lookup as not offered with the Microsoft CLI identity", () => {
  const report = directoryLookup(configuration("microsoft-cli", ["users"]), { optional_resources: { [lookup.resource]: ["User.ReadBasic.All"] } });
  assert.equal(report.enabled, false);
  assert.equal(report.message, lookup.messages.mode_unsupported);
});

test("the setup guidance reads lookup consent with app consent, after sign-in for an existing app, with every value filled in", async () => {
  const stdout = await everySection(cli);
  const at = (name) => stdout.indexOf(`\n# ${name}\n`);
  assert.ok(at("setup/entra-app/check-rights") > 0);
  assert.ok(at("setup/entra-app/check-rights") < at("setup/entra-app/ask-permission"));
  assert.ok(at("setup/entra-app/ask-permission") < at("setup/entra-app/directory-lookup"));
  assert.ok(at("setup/entra-app/directory-lookup") < at("setup/entra-app/create"));
  const lookupGuidance = stdout.slice(at("setup/entra-app/directory-lookup"), at("setup/entra-app/create"));
  assert.match(lookupGuidance, /use people lookup \(`users`\) by default/u);
  assert.match(lookupGuidance, /Read whether Microsoft has granted a lookup kind with `[^`]+ app consent`, never with the Azure CLI/u);
  assert.match(lookupGuidance, /\*\*Existing app\*\*[^\n]*Continue to `setup\/sign-in`[^\n]*then run `[^`]+ app consent`/u);
  assert.match(lookupGuidance, /Missing administrator consent for a lookup kind therefore shows only after this first sign-in/u);
  assert.match(lookupGuidance, /`unverified` means consent could not be read, never that it is missing/u);
  assert.doesNotMatch(stdout, /list-grants|oauth2PermissionGrants/u);
  const back = lookupGuidance.match(/^- \*\*Existing app, back here after its first sign-in:\*\*.*$/mu)?.[0] ?? "";
  assert.match(back, /no second sign-in is needed: go on with the Next line of `setup\/sign-in`/u);
  assert.match(back, /as in `setup\/entra-app\/create` item 6 and verify as in item 7/u);
  assert.match(back, /without asking again, since approving the change covers it, say one sentence that Microsoft sign-in is opening in the browser and run one more full `[^`]+ auth login --directory-lookup <kinds>`[^.]*, and run `[^`]+ app consent` again/u);
  assert.match(back, /Do not return to this page after it\./u);
  const next = lookupGuidance.match(/^Next: .*$/mu)?.[0] ?? "";
  assert.match(next, /For an existing app on its first visit, .*otherwise `setup\/sign-in`; on its return after the first sign-in, follow the two ways out above\./u);
  assert.doesNotMatch(next, /otherwise `setup\/sign-in`\.$/u);
  const signIn = stdout.slice(at("setup/sign-in"), at("setup/sign-in-problems"));
  assert.match(signIn, /Only after the first sign-in of an existing app, return to `setup\/entra-app\/directory-lookup`.*After any later sign-in, do not return to it\./u);
  assert.doesNotMatch(signIn, /For an existing app, return to/u);
  assert.match(lookupGuidance, /Do not ask a separate people-lookup question/u);
  assert.match(lookupGuidance, /Microsoft Entra object IDs/u);
  assert.ok(stdout.includes(`az ad sp show --id ${graph.app_id}`));
  assert.ok(stdout.includes("'User.ReadBasic.All','GroupMember.Read.All','Application.Read.All'"));
  assert.equal(/\{[a-z_]+\}/u.test(stdout), false);
  assert.match(stdout, /Never grant consent/u);
});

test("the command-line status reports the lookup locally, and the option is refused outside auth login or with an unknown kind", async (t) => {
  const { home, env, flags } = await isolated(t);
  const status = JSON.parse((await run(process.execPath, [cli, "status", ...flags], { env, cwd: home })).stdout);
  assert.equal(status.directory_lookup.enabled, false);
  assert.deepEqual(status.directory_lookup.chosen, []);
  const refused = async (...values) => JSON.parse((await run(process.execPath, [cli, ...values, ...flags], { env, cwd: home }).catch((error) => error)).stderr.trim().split("\n").at(-1));
  assert.equal((await refused("status", "--directory-lookup", "users")).error.message, settings.cli.messages.login_only.replace("{program}", launcherFor(settings, await realpath(cli))));
  const unknown = await refused("auth", "login", "--directory-lookup", "everyone");
  assert.equal(unknown.error.code, "cli_argument_invalid");
  assert.match(unknown.error.message, /users, groups, service_principals/u);
  assert.deepEqual(await readdir(home), []);
});
