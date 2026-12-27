import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cliEnvironment, temporary } from "./corpus-fixture.mjs";
import { lookupKinds, permissionApis } from "../dist/configuration/permissions.js";
import { appConsent } from "../dist/onboarding/consent.js";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const consent = JSON.parse(await readFile(new URL("../config/onboarding/consent.json", import.meta.url), "utf8"));
const apis = permissionApis(JSON.parse(await readFile(new URL("../config/setup/permissions.json", import.meta.url), "utf8")));
const lookup = settings.directory_lookup;
const named = settings.sign_in_scopes.modes["own-app"];
const tenant = "33333333-3333-4333-8333-333333333333";
const client = "11111111-1111-4111-8111-111111111111";
const account = { username: "synthetic@example.invalid", tenant_id: tenant };

const resourceOf = (key) => Object.keys(named).find((resource) => named[resource].permissions === key);
const requestFor = (key) => settings.authentication.resources[resourceOf(key)].scopes;
const keyOf = (scopes) => apis.find((api) => requestFor(api.key)[0] === scopes[0]).key;
const api = (key) => apis.find((entry) => entry.key === key);
const token = (key, scopes) => ({ granted: [...scopes.map((scope) => `${named[resourceOf(key)].audience}${settings.sign_in_scopes.separator}${scope}`), "openid"] });
const userGranted = (key) => token(key, api(key).scopes.user);
const entryOf = (report, key) => report.apis.find((entry) => entry.api === key);

function configuration(mode = "own-app") {
  return { settings, entry_path: cli, authentication: { mode, tenant_id: tenant, client_id: client }, lookup_kinds: lookupKinds(apis, lookup.permissions), permission_apis: apis };
}

function authentication(answer) {
  const asked = [];
  return {
    asked,
    inspect: async (scopes) => {
      asked.push(scopes);
      return answer(keyOf(scopes));
    },
    status: async () => ({ configured: true, account_selected: true, account }),
    login: async () => {
      throw new Error("A consent check must never sign in.");
    },
  };
}

async function run(args, where) {
  try {
    const { stdout } = await execute(process.execPath, [cli, ...args, "--home", join(where, "state"), "--config", join(where, "profile.json")], { env: cliEnvironment(), cwd: where, timeout: 60000 });
    return { code: 0, stdout: JSON.parse(stdout) };
  } catch (error) {
    return { code: error.code, stdout: error.stdout.trim().startsWith("{") ? JSON.parse(error.stdout) : error.stdout, stderr: error.stderr };
  }
}

test("every required permission granted is consented; an ungranted optional one is listed, and lookup kinds follow their scopes", async () => {
  const signedIn = authentication(userGranted);
  const report = await appConsent(configuration(), signedIn);
  assert.equal(report.state, "consented");
  assert.deepEqual(signedIn.asked, apis.map((entry) => requestFor(entry.key)));
  assert.deepEqual({ tenant_id: report.tenant_id, client_id: report.client_id, account: report.account }, { tenant_id: tenant, client_id: client, account });
  const fabric = entryOf(report, "fabric");
  assert.equal(fabric.state, "checked");
  assert.deepEqual(fabric.required, { granted: api("fabric").scopes.user, not_granted: [], unverified: [] });
  assert.deepEqual(fabric.optional.not_granted, api("fabric").scopes.admin);
  assert.deepEqual(report.lookup_kinds, { users: "granted", groups: "not_granted", service_principals: "not_granted" });
  assert.equal(report.next, consent.next.consented);
  assert.deepEqual(report.notes, consent.notes);
});

test("a required permission missing from the token, or refused by Microsoft as not consented, makes consent incomplete", async () => {
  const fabric = api("fabric").scopes.user;
  const report = await appConsent(configuration(), authentication((key) => {
    if (key === "fabric") return token(key, fabric.slice(1));
    if (key === "sql") return { refused: "not_granted", microsoft_error: "consent_required", microsoft_code: "AADSTS65001" };
    return userGranted(key);
  }));
  assert.equal(report.state, "incomplete");
  assert.deepEqual(entryOf(report, "fabric").required.not_granted, [fabric[0]]);
  const sql = entryOf(report, "sql");
  assert.equal(sql.state, "checked");
  assert.deepEqual(sql.required, { granted: [], not_granted: api("sql").scopes.user, unverified: [] });
  assert.deepEqual([sql.reason, sql.microsoft_error, sql.microsoft_code], ["not_granted", "consent_required", "AADSTS65001"]);
  assert.equal(sql.refused, undefined);
  assert.match(report.next, / onboarding --section setup\/sign-in-problems /u);
});

test("consent that cannot be read is unverified with its reason, and never reported as not granted", async () => {
  const report = await appConsent(configuration(), authentication(() => ({ refused: "not_signed_in" })));
  assert.equal(report.state, "unverified");
  for (const entry of report.apis) {
    assert.equal(entry.state, "unverified");
    assert.equal(entry.reason, "not_signed_in");
    assert.match(entry.message, / auth login\.$/u);
    assert.deepEqual([...entry.required.not_granted, ...entry.optional.not_granted], []);
  }
  assert.deepEqual(Object.values(report.lookup_kinds), Object.keys(report.lookup_kinds).map(() => "unverified"));
  assert.equal(report.next, consent.next.unverified);
});

test("a known gap among unreadable answers is incomplete, so the actionable part is reported", async () => {
  const report = await appConsent(configuration(), authentication((key) => key === "storage" ? { refused: "not_granted" } : { refused: "interaction_required", microsoft_code: "AADSTS50076" }));
  assert.equal(report.state, "incomplete");
  assert.equal(entryOf(report, "fabric").reason, "interaction_required");
  assert.deepEqual(entryOf(report, "storage").required.not_granted, api("storage").scopes.user);
});

test("the Microsoft CLI identity has no own app to check and asks Microsoft nothing", async () => {
  const unused = authentication(() => assert.fail("inspect must not run"));
  const report = await appConsent(configuration("microsoft-cli"), unused);
  assert.equal(report.state, "not_applicable");
  assert.equal(report.apis, undefined);
  assert.deepEqual(unused.asked, []);
});

test("app consent on the command line reports unverified, exits 0 and writes nothing without a configured app or sign-in", async (t) => {
  const where = await temporary(t, "spotultra-app-consent-");
  const byDefault = await run(["app", "consent"], where);
  assert.deepEqual([byDefault.code, byDefault.stdout.state], [0, "not_applicable"]);
  const unconfigured = await run(["app", "consent", "--auth-mode", "own-app"], where);
  assert.equal(unconfigured.code, 0);
  assert.equal(unconfigured.stdout.state, "unverified");
  assert.deepEqual([...new Set(unconfigured.stdout.apis.map((entry) => entry.reason))], ["not_configured"]);
  const unsigned = await run(["app", "consent", "--tenant", tenant, "--client-id", client], where);
  assert.equal(unsigned.code, 0);
  assert.deepEqual([...new Set(unsigned.stdout.apis.map((entry) => entry.reason))], ["not_signed_in"]);
  assert.deepEqual(await readdir(where), []);
});

test("app consent appears in help next to app requirements", async (t) => {
  const where = await temporary(t, "spotultra-app-consent-help-");
  const { stdout } = await execute(process.execPath, [cli, "help"], { env: cliEnvironment(), cwd: where });
  assert.match(stdout, /^ {2}app requirements .*\n {2}app consent {16}Ask Microsoft, silently and read-only/mu);
});
