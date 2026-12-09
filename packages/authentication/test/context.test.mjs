import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { configuredIdentity } from "../dist/configuration.js";
import { authenticationInput, deferred, gatewayCode, nextTurn, timeouts } from "./fixtures/authentication.mjs";

const { selectionKey } = await import("../dist/selection.js");
let scenario;

mock.module(new URL("../dist/runtime.js", import.meta.url).href, {
  exports: {
    createRuntime: async () => {
      scenario.runtimeCalls += 1;
      if (scenario.runtime === undefined) throw new Error("Protected authentication runtime access is forbidden for context reads.");
      return scenario.runtime;
    },
  },
});

mock.module(new URL("../dist/browser.js", import.meta.url).href, {
  exports: {
    openBrowser: async () => { throw new Error("Browser access is forbidden for context reads."); },
  },
});

mock.module(new URL("../dist/selection.js", import.meta.url).href, {
  exports: {
    selectionKey,
    readSelection: async () => {
      scenario.selectionReads += 1;
      return scenario.readSelection ? scenario.readSelection() : structuredClone(scenario.selection);
    },
    writeSelection: async () => { throw new Error("Selection writes are forbidden for context reads."); },
    removeSelection: async () => {
      scenario.selectionRemoves += 1;
      scenario.selection = undefined;
    },
  },
});

const { createAuthentication } = await import("../dist/authentication.js");

function setup(settings) {
  const input = authenticationInput(settings);
  const identity = configuredIdentity(input);
  scenario = {
    input,
    identity,
    selection: {
      homeAccountId: "synthetic-home-account",
      tenantId: identity.tenantId,
      clientId: identity.clientId,
      authority: identity.authority,
      username: "synthetic@example.invalid",
    },
    selectionReads: 0,
    selectionRemoves: 0,
    runtimeCalls: 0,
  };
  return scenario;
}

function allowLogout(current, remove = async () => undefined) {
  current.runtime = {
    app: {
      getTokenCache: () => ({
        getAccountByHomeId: async () => ({ homeAccountId: current.selection.homeAccountId }),
        removeAccount: remove,
      }),
    },
  };
}

test("context returns immutable tenant and stable account identity without initializing protected authentication", async () => {
  const current = setup();
  const context = await createAuthentication(current.input).context();
  assert.deepEqual(context, { tenant_id: current.identity.tenantId, account_id: current.selection.homeAccountId });
  assert.equal(Object.isFrozen(context), true);
  assert.equal(current.runtimeCalls, 0);
  assert.equal(current.selectionReads, 1);
  assert.equal(JSON.stringify(context).includes(current.selection.username), false);
});

test("context pins the account and a changed selection is rejected before token or context access", async () => {
  const current = setup();
  const authentication = createAuthentication(current.input);
  await authentication.context();
  current.selection.homeAccountId = "other-home-account";
  await assert.rejects(authentication.context(), gatewayCode("auth_selection_changed"));
  await assert.rejects(authentication.acquire("fabric"), gatewayCode("auth_selection_changed"));
  assert.equal(current.runtimeCalls, 0);
});

test("username changes do not replace the stable selected account identity", async () => {
  const current = setup();
  const authentication = createAuthentication(current.input);
  const first = await authentication.context();
  current.selection.username = "renamed@example.invalid";
  assert.deepEqual(await authentication.context(), first);
  assert.equal(current.runtimeCalls, 0);
});

test("context requires configured identity and a selected account without creating authentication state", async () => {
  const current = setup();
  current.selection = undefined;
  await assert.rejects(createAuthentication(current.input).context(), gatewayCode("auth_login_required"));
  const missing = { ...current.input };
  delete missing.tenant_id;
  await assert.rejects(createAuthentication(missing).context(), gatewayCode("auth_configuration_required"));
  assert.equal(current.selectionReads, 1);
  assert.equal(current.runtimeCalls, 0);
});

test("context rejects cancellation before reading account metadata", async () => {
  const current = setup();
  const caller = new AbortController();
  caller.abort();
  await assert.rejects(createAuthentication(current.input).context(caller.signal), gatewayCode("auth_cancelled"));
  assert.equal(current.selectionReads, 0);
  assert.equal(current.runtimeCalls, 0);
});

test("context cancellation discards a late metadata read without pinning its account", async () => {
  const current = setup();
  const waiting = deferred();
  const response = deferred();
  const first = structuredClone(current.selection);
  current.readSelection = async () => {
    if (current.selectionReads === 1) {
      waiting.resolve();
      return response.promise;
    }
    return structuredClone(current.selection);
  };
  const caller = new AbortController();
  const authentication = createAuthentication(current.input);
  const pending = authentication.context(caller.signal);
  const rejected = assert.rejects(pending, gatewayCode("auth_cancelled"));
  await waiting.promise;
  caller.abort();
  await rejected;
  current.selection.homeAccountId = "next-home-account";
  response.resolve(first);
  await nextTurn();
  assert.equal((await authentication.context()).account_id, "next-home-account");
  assert.equal(current.runtimeCalls, 0);
});

test("context metadata reads are deadline bounded and discard late values", async () => {
  const current = setup({ token_timeout_ms: timeouts.deadline_timeout_ms });
  const response = deferred();
  const original = structuredClone(current.selection);
  current.readSelection = async () => current.selectionReads === 1 ? response.promise : structuredClone(current.selection);
  const authentication = createAuthentication(current.input);
  await assert.rejects(authentication.context(), gatewayCode("auth_timeout"));
  current.selection.homeAccountId = "next-after-timeout";
  response.resolve(original);
  await nextTurn();
  assert.equal((await authentication.context()).account_id, "next-after-timeout");
  assert.equal(current.runtimeCalls, 0);
});

test("a context read cannot resume across completed logout", async () => {
  const current = setup();
  const waiting = deferred();
  const response = deferred();
  const original = structuredClone(current.selection);
  current.readSelection = async () => {
    if (current.selectionReads === 1) {
      waiting.resolve();
      return response.promise;
    }
    return structuredClone(current.selection);
  };
  allowLogout(current);
  const authentication = createAuthentication(current.input);
  const pending = authentication.context();
  const rejected = assert.rejects(pending, gatewayCode("auth_selection_changed"));
  await waiting.promise;
  assert.deepEqual(await authentication.logout(), { removed: true, browser_sign_out: false });
  response.resolve(original);
  await rejected;
  assert.equal(current.selectionRemoves, 1);
  assert.equal(current.runtimeCalls, 1);
});

test("context refuses while explicit management is active", async () => {
  const current = setup();
  const started = deferred();
  const removed = deferred();
  allowLogout(current, async () => { started.resolve(); return removed.promise; });
  const authentication = createAuthentication(current.input);
  const logout = authentication.logout();
  await started.promise;
  const readsBefore = current.selectionReads;
  await assert.rejects(authentication.context(), gatewayCode("auth_operation_in_progress"));
  assert.equal(current.selectionReads, readsBefore);
  removed.resolve();
  await logout;
});
