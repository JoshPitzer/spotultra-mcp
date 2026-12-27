import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { loadConfiguration } from "../dist/configuration/load.js";
import { signInSettings } from "../dist/configuration/sign-in.js";
import { lookupKinds, permissionApis } from "../dist/configuration/permissions.js";
import { createAuthoredCredentialAdapter } from "../dist/credentials/authored.js";
import { directoryLookup } from "../dist/onboarding/collector.js";
import { appConsent } from "../dist/onboarding/consent.js";
import { temporary } from "./corpus-fixture.mjs";

const entry = new URL("../dist/cli.mjs", import.meta.url).href;
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const apis = permissionApis(JSON.parse(await readFile(new URL("../config/setup/permissions.json", import.meta.url), "utf8")));
const lookup = settings.directory_lookup;
const tenant = "abcdefab-1234-4234-8234-abcdefabcdef";
const client = "cccccccc-1234-4234-8234-cccccccccccc";
const held = ["User.Read.All", "Group.ReadWrite.All", "Application.ReadWrite.All", "Directory.AccessAsUser.All"];

for (const name of Object.values(settings.environment)) delete process.env[name];

async function modeOf(t, authentication, options = {}, environment = {}) {
  const home = await temporary(t, "sign-in-mode-");
  const profile = join(home, "profile.json");
  if (authentication !== undefined) await writeFile(profile, JSON.stringify({ authentication }));
  Object.assign(process.env, environment);
  try { return (await loadConfiguration(entry, { home, profile, ...options })).authentication.mode; }
  finally { for (const name of Object.keys(environment)) delete process.env[name]; }
}

function configuration(chosen) {
  const mode = "azure-cli";
  return {
    settings, entry_path: "/program/cli.mjs", authentication: { mode, tenant_id: tenant, ...(chosen === undefined ? {} : { directory_lookup: chosen }) },
    sign_in: signInSettings(settings, mode, apis, chosen ?? []), lookup_kinds: lookupKinds(apis, lookup.permissions), permission_apis: apis,
  };
}

test("a new installation signs in through the Azure CLI", async (t) => {
  assert.equal(await modeOf(t), "azure-cli");
  assert.equal(await modeOf(t, { tenant_id: tenant }), "azure-cli");
});

test("a saved sign-in option is kept", async (t) => {
  assert.equal(await modeOf(t, { mode: "own-app", tenant_id: tenant, client_id: client }), "own-app");
  assert.equal(await modeOf(t, { mode: "own-app", tenant_id: tenant }), "own-app");
  assert.equal(await modeOf(t, { mode: "microsoft-cli", tenant_id: tenant }), "microsoft-cli");
  assert.equal(await modeOf(t, { mode: "azure-cli", tenant_id: tenant }), "azure-cli");
});

test("an app ID selects the own Entra app wherever it is given without a sign-in option", async (t) => {
  assert.equal(await modeOf(t, { tenant_id: tenant, client_id: client }), "own-app");
  assert.equal(await modeOf(t, undefined, { client_id: client }), "own-app");
  assert.equal(await modeOf(t, undefined, {}, { [settings.environment.client_id]: client }), "own-app");
});

test("the person can switch either way with one login option", async (t) => {
  assert.equal(await modeOf(t, { mode: "azure-cli", tenant_id: tenant }, { client_id: client }), "own-app");
  assert.equal(await modeOf(t, { mode: "own-app", tenant_id: tenant, client_id: client }, { auth_mode: "azure-cli" }), "azure-cli");
});

test("the Azure CLI sign-in covers every resource, and Graph only when a lookup is chosen", () => {
  const all = Object.keys(settings.authentication.resources);
  assert.deepEqual(Object.keys(configuration().sign_in.settings.resources), all.filter((name) => name !== lookup.resource));
  assert.deepEqual(Object.keys(configuration(["users"]).sign_in.settings.resources), all);
});

test("the lookup accepts the Azure CLI's broader permissions, only for the chosen kinds", () => {
  const signIn = { optional_resources: { [lookup.resource]: held } };
  const kinds = (chosen) => directoryLookup(configuration(chosen), signIn).kinds;
  assert.deepEqual(kinds(["users"]), { users: true, groups: false, service_principals: false });
  assert.deepEqual(kinds(["users", "groups", "service_principals"]), { users: true, groups: true, service_principals: true });
  assert.match(directoryLookup(configuration(), signIn).message, /auth login --directory-lookup/u);
  const refused = directoryLookup(configuration(["users"]), { optional_resources: {} });
  assert.equal(refused.enabled, false);
  assert.doesNotMatch(refused.message, /app/u);
});

test("the Azure CLI's permissions are reported as unnamed, and a refused token never suggests consent", async () => {
  const identity = { tenant_id: tenant, account_id: "account" };
  const authentication = {
    context: async () => identity, acquire: async () => { throw new Error("private detail"); },
    granted: () => ["user_impersonation"], optional: async () => ({ [lookup.resource]: held }),
  };
  const adapter = createAuthoredCredentialAdapter({ configuration: configuration(["users"]), authentication, applicationAuthentication: {} });
  const credentials = adapter.credentialsFor({ failure: (code, message) => Object.assign(new Error(message), { code }) });
  assert.equal(await credentials.granted("fabric", identity), "unnamed");
  assert.deepEqual(await credentials.optional(lookup.resource), ["User.Read.All"]);
  await assert.rejects(credentials.acquire("fabric", identity), (error) => !/consent|private detail/u.test(error.message));
});

test("the Azure CLI sign-in has no app whose consent could be checked", async () => {
  assert.equal((await appConsent(configuration(), {})).state, "not_applicable");
});
