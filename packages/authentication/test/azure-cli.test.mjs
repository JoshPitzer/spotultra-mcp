import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createAuthentication } from "../dist/authentication.js";
import { configuredIdentity } from "../dist/configuration.js";
import { authenticationInput, gatewayCode } from "./fixtures/authentication.mjs";

const az = fileURLToPath(new URL("./fixtures/az.mjs", import.meta.url));
const tenant = "11111111-1111-4111-8111-111111111111";
const otherTenant = "99999999-9999-4999-8999-999999999999";
const graphScope = "https://graph.example.test/.default";
const user = { tid: tenant, oid: "aaaaaaaa-1111-4111-8111-111111111111", upn: "first@example.invalid", scp: "user_impersonation User.Read.All" };
const other = { ...user, oid: "bbbbbbbb-1111-4111-8111-111111111111", upn: "second@example.invalid" };
const inSeconds = (seconds) => Math.floor(Date.now() / 1000) + seconds;

async function setup(t, { commands, lifetime = 3600 } = {}) {
  const home = await mkdtemp(join(tmpdir(), "spotultra-azure-cli-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const state = join(home, "az-state.json");
  const calls = join(home, "az-calls.jsonl");
  await writeFile(calls, "");
  const answer = (value) => writeFile(state, JSON.stringify(value));
  const signedIn = (claims, rest = {}) => answer({ claims: { exp: inSeconds(lifetime), ...claims }, ...rest });
  const base = authenticationInput();
  const { client_id: _clientId, ...withoutApp } = base;
  const input = { ...withoutApp, home, mode: "azure-cli", settings: { ...base.settings, token_timeout_ms: 30000, login_timeout_ms: 60000, azure_cli: { ...base.settings.azure_cli, commands: { default: commands ?? [[process.execPath, az, state, calls]] } } } };
  await signedIn(user);
  return {
    input, answer, signedIn, create: () => createAuthentication(input),
    calls: async () => (await readFile(calls, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line)),
  };
}

test("login locks the tenant and the user of the Azure CLI session, with no app ID and no browser", async (t) => {
  const current = await setup(t);
  const authentication = current.create();
  const reply = await authentication.login({});
  assert.equal(reply.complete, true);
  assert.equal(reply.mode, "azure-cli");
  assert.deepEqual(reply.account, { username: user.upn, tenant_id: tenant });
  assert.deepEqual(reply.browser_requests, []);
  assert.deepEqual(await authentication.context(), { tenant_id: tenant, account_id: `${user.oid}.${tenant}` });
  const calls = await current.calls();
  assert.equal(calls.length, Object.keys(current.input.settings.resources).length);
  for (const args of calls) assert.equal(args[args.indexOf("--tenant") + 1], tenant);
  const status = await current.create().status();
  assert.deepEqual([status.configured, status.account_selected, status.mode], [true, true, "azure-cli"]);
  assert.deepEqual(status.optional_resources, { graph: ["user_impersonation", "User.Read.All"] });
  assert.equal(JSON.stringify([reply, status]).includes("header."), false);
});

test("a token is asked for once and kept in memory until shortly before it expires", async (t) => {
  const current = await setup(t);
  await current.create().login({ resource: "fabric" });
  const authentication = current.create();
  const tokens = await Promise.all([authentication.acquire("fabric"), authentication.acquire("fabric"), authentication.acquire("fabric")]);
  assert.equal(new Set(tokens).size, 1);
  assert.equal((await current.calls()).length, 2);
  assert.notEqual(await authentication.acquire("sql"), tokens[0]);
  assert.equal((await current.calls()).length, 3);
});

test("a token inside the refresh margin is asked for again", async (t) => {
  const current = await setup(t, { lifetime: 60 });
  await current.create().login({ resource: "fabric" });
  const authentication = current.create();
  await authentication.acquire("fabric");
  await authentication.acquire("fabric");
  assert.equal((await current.calls()).length, 3);
});

test("another user in the Azure CLI is refused, and the locked user works again after returning", async (t) => {
  const current = await setup(t);
  await current.create().login({ resource: "fabric" });
  const authentication = current.create();
  await current.signedIn(other);
  await assert.rejects(authentication.acquire("fabric"), (error) => {
    assert.equal(error.code, "auth_account_mismatch");
    assert.match(error.message, /locked to first@example\.invalid.*signed in as second@example\.invalid/u);
    return true;
  });
  await current.signedIn(user);
  assert.ok(await authentication.acquire("fabric"));
  await current.signedIn(other);
  assert.equal((await current.create().login({ resource: "fabric" })).account.username, other.upn);
});

test("a token of another tenant is refused", async (t) => {
  const current = await setup(t);
  await current.signedIn({ ...user, tid: otherTenant });
  await assert.rejects(current.create().login({}), gatewayCode("auth_tenant_mismatch"));
  assert.equal((await current.create().status()).account_selected, false);
});

test("an application signed in to the Azure CLI is refused", async (t) => {
  const current = await setup(t);
  const { scp: _scopes, ...application } = user;
  await current.signedIn(application);
  await assert.rejects(current.create().login({}), gatewayCode("auth_account_unsupported"));
});

test("a missing session names the az login command and keeps the Azure CLI's own text out of the reply", async (t) => {
  const current = await setup(t);
  for (const [failure, code] of [["ERROR: Please run 'az login' to setup account.", undefined], ["ERROR: AADSTS50078: private detail", "AADSTS50078"]]) {
    await current.answer({ failure });
    await assert.rejects(current.create().login({}), (error) => {
      assert.equal(error.code, "auth_login_required");
      assert.ok(error.message.includes(`az login --tenant ${tenant} --allow-no-subscriptions`));
      assert.equal(error.message.includes("private detail"), false);
      assert.equal(error.details?.microsoft_code, code);
      return true;
    });
  }
  await current.answer({ failure: "ERROR: connection reset, private detail" });
  await assert.rejects(current.create().login({}), (error) => error.code === "auth_token_unavailable" && !error.message.includes("private detail"));
});

test("one refused resource leaves the others signed in, and a refused optional one does not make login incomplete", async (t) => {
  const current = await setup(t);
  await current.signedIn(user, { failures: { [graphScope]: "ERROR: AADSTS65001" } });
  const reply = await current.create().login({});
  assert.equal(reply.complete, true);
  assert.equal(reply.resources.find(({ resource }) => resource === "graph").microsoft_code, "AADSTS65001");
  assert.deepEqual((await current.create().status()).optional_resources, {});
});

test("later command locations are tried when az is not on the path, and none found is reported as missing", async (t) => {
  const absent = [join(tmpdir(), "spotultra-no-such-az")];
  const missing = await setup(t, { commands: [absent] });
  await assert.rejects(missing.create().login({}), gatewayCode("auth_azure_cli_missing"));
  const found = await setup(t);
  found.input.settings.azure_cli.commands.default.unshift(absent);
  assert.equal((await found.create().login({ resource: "fabric" })).complete, true);
});

test("logout forgets the account and refuses consent-only options, without touching the Azure CLI", async (t) => {
  const current = await setup(t);
  const authentication = current.create();
  await assert.rejects(authentication.login({ consent: true }), gatewayCode("auth_consent_unsupported"));
  await authentication.login({ resource: "fabric" });
  await authentication.acquire("fabric");
  const before = (await current.calls()).length;
  assert.deepEqual(await authentication.logout(), { removed: true, browser_sign_out: false });
  await assert.rejects(authentication.acquire("fabric"), gatewayCode("auth_login_required"));
  assert.equal((await current.calls()).length, before);
  assert.deepEqual(await authentication.logout(), { removed: false, browser_sign_out: false });
});

test("each sign-in option keeps its own account record", () => {
  const input = authenticationInput();
  const partition = (mode, client_id = input.client_id) => configuredIdentity({ ...input, mode, client_id }).partition;
  assert.equal(new Set([partition("own-app"), partition("microsoft-cli"), partition("azure-cli")]).size, 3);
  assert.equal(partition("microsoft-cli"), partition("own-app", input.settings.alternative_client_id));
});
