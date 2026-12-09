import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { GatewayError } from "@spotultra/gateway-core";
import { configuredIdentity } from "../dist/configuration.js";
import { authenticationInput, deferred, gatewayCode, nextTurn } from "./fixtures/authentication.mjs";

const { selectionKey } = await import("../dist/selection.js");
let scenario;

mock.module(new URL("../dist/runtime.js", import.meta.url).href, {
  exports: {
    createRuntime: async (...args) => {
      scenario.runtimeCalls += 1;
      return scenario.createRuntime ? scenario.createRuntime(...args) : scenario.runtime;
    },
  },
});

mock.module(new URL("../dist/browser.js", import.meta.url).href, {
  exports: {
    openBrowser: async () => {
      scenario.browserCalls += 1;
      throw new Error("Browser access is forbidden in authentication regression tests.");
    },
  },
});

mock.module(new URL("../dist/selection.js", import.meta.url).href, {
  exports: {
    selectionKey,
    readSelection: async (...args) => {
      scenario.selectionReads += 1;
      return scenario.readSelection ? scenario.readSelection(...args) : structuredClone(scenario.selection);
    },
    writeSelection: async (_identity, selection) => {
      scenario.selectionWrites += 1;
      scenario.selection = structuredClone(selection);
    },
    removeSelection: async () => {
      scenario.selectionRemoves += 1;
      scenario.selection = undefined;
    },
  },
});

mock.module(new URL("../dist/grants.js", import.meta.url).href, {
  exports: {
    readGrants: async (_identity, selection) => scenario.grants?.selection === selectionKey(selection) ? structuredClone(scenario.grants.resources) : {},
    writeGrants: async (_identity, selection, resources) => {
      scenario.grantWrites += 1;
      scenario.grants = { selection: selectionKey(selection), resources: structuredClone(resources) };
    },
    removeGrants: async () => {
      scenario.grants = undefined;
    },
  },
});

const { createAuthentication } = await import("../dist/authentication.js");

function setup(settings) {
  const input = authenticationInput(settings);
  const identity = configuredIdentity(input);
  const account = {
    homeAccountId: "synthetic-home-account",
    environment: "login.example.invalid",
    tenantId: identity.tenantId,
    username: "synthetic@example.invalid",
    localAccountId: "synthetic-local-account",
  };
  const current = {
    input,
    identity,
    account,
    selection: {
      homeAccountId: account.homeAccountId,
      tenantId: identity.tenantId,
      clientId: identity.clientId,
      authority: identity.authority,
      username: account.username,
    },
    runtimeCalls: 0,
    browserCalls: 0,
    selectionReads: 0,
    selectionWrites: 0,
    selectionRemoves: 0,
    grantWrites: 0,
    accountReads: 0,
    removals: 0,
    interactiveCalls: 0,
    silentCalls: [],
    result(token = "synthetic-token") {
      return { account: current.account, tenantId: identity.tenantId, accessToken: token };
    },
  };
  const cache = {
    getAccountByHomeId: async (homeAccountId) => {
      current.accountReads += 1;
      assert.equal(homeAccountId, current.selection?.homeAccountId ?? account.homeAccountId);
      return current.lookup ? current.lookup(homeAccountId) : current.account;
    },
    removeAccount: async (selected) => {
      current.removals += 1;
      return current.remove ? current.remove(selected) : undefined;
    },
  };
  current.runtime = {
    app: {
      getTokenCache: () => cache,
      acquireTokenSilent: async (request) => {
        current.silentCalls.push(request);
        return current.silent ? current.silent(request) : current.result();
      },
      acquireTokenInteractive: async () => {
        current.interactiveCalls += 1;
        throw new Error("Interactive sign-in is forbidden in acquisition regression tests.");
      },
    },
    interactionRequired: (error) => error?.kind === "interaction_required",
    accountUnavailable: (error) => error?.kind === "account_unavailable",
  };
  scenario = current;
  return current;
}

function noInteractive(current) {
  assert.equal(current.interactiveCalls, 0);
  assert.equal(current.browserCalls, 0);
  assert.equal(current.selectionWrites, 0);
}

test("20 fresh authentication instances serialize 80 staggered mixed resource acquisitions", async () => {
  let maximumSdkConcurrency = 0;
  let totalSilentCalls = 0;
  let totalLookups = 0;
  let totalRuntimes = 0;
  const resources = ["fabric", "powerbi", "fabric", "powerbi"];
  for (let round = 0; round < 20; round += 1) {
    const current = setup();
    const started = deferred();
    let sdkConcurrency = 0;
    current.silent = async ({ scopes }) => {
      sdkConcurrency += 1;
      maximumSdkConcurrency = Math.max(maximumSdkConcurrency, sdkConcurrency);
      try {
        if (sdkConcurrency > 1) throw { kind: "interaction_required" };
        started.resolve();
        await nextTurn();
        return current.result(`synthetic-token:${scopes[0]}`);
      } finally {
        sdkConcurrency -= 1;
      }
    };
    const authentication = createAuthentication(current.input);
    const acquisitions = [authentication.acquire(resources[0])];
    await started.promise;
    acquisitions.push(authentication.acquire(resources[1]));
    await Promise.resolve();
    acquisitions.push(authentication.acquire(resources[2]));
    await Promise.resolve();
    acquisitions.push(authentication.acquire(resources[3]));
    const tokens = await Promise.all(acquisitions);
    assert.deepEqual(tokens, resources.map((resource) => `synthetic-token:${current.input.settings.resources[resource].scopes[0]}`));
    assert.equal(current.silentCalls.length, 4);
    assert.equal(current.accountReads, 1);
    assert.equal(current.runtimeCalls, 1);
    assert.equal(sdkConcurrency, 0);
    noInteractive(current);
    totalSilentCalls += current.silentCalls.length;
    totalLookups += current.accountReads;
    totalRuntimes += current.runtimeCalls;
  }
  assert.equal(totalSilentCalls, 80);
  assert.equal(totalLookups, 20);
  assert.equal(totalRuntimes, 20);
  assert.equal(maximumSdkConcurrency, 1);
});

test("a transient interaction requirement retries silently and succeeds on attempt two", async () => {
  const current = setup();
  current.silent = async () => {
    if (current.silentCalls.length === 1) throw { kind: "interaction_required" };
    return current.result("second-attempt");
  };
  const authentication = createAuthentication(current.input);
  assert.equal(await authentication.acquire("fabric"), "second-attempt");
  assert.equal(current.input.settings.silent_acquire_attempts, 2);
  assert.equal(current.silentCalls.length, 2);
  assert.equal(current.accountReads, 1);
  assert.equal(current.silentCalls[0].account, current.silentCalls[1].account);
  noInteractive(current);
});

test("a permanent interaction requirement exhausts two silent attempts and returns typed login required", async () => {
  const current = setup();
  current.silent = async () => { throw { kind: "interaction_required" }; };
  const authentication = createAuthentication(current.input);
  await assert.rejects(authentication.acquire("powerbi"), gatewayCode("auth_login_required"));
  assert.equal(current.silentCalls.length, current.input.settings.silent_acquire_attempts);
  assert.equal(current.silentCalls.length, 2);
  assert.equal(current.accountReads, 1);
  noInteractive(current);
});

test("nonretryable SDK failures make one silent attempt and return typed token unavailable", async () => {
  const current = setup();
  current.silent = async () => { throw new Error("Synthetic SDK failure"); };
  await assert.rejects(createAuthentication(current.input).acquire("fabric"), gatewayCode("auth_token_unavailable"));
  assert.equal(current.silentCalls.length, 1);
  assert.equal(current.accountReads, 1);
  noInteractive(current);
});

test("a missing cached account invalidates the lookup and recovers within the configured attempt limit", async () => {
  const current = setup();
  current.lookup = async () => current.accountReads === 1 ? null : current.account;
  assert.equal(await createAuthentication(current.input).acquire("fabric"), "synthetic-token");
  assert.equal(current.accountReads, 2);
  assert.equal(current.silentCalls.length, 1);
  noInteractive(current);
});

test("a permanently missing cached account exhausts account lookup attempts without calling the SDK", async () => {
  const current = setup();
  current.lookup = async () => null;
  await assert.rejects(createAuthentication(current.input).acquire("fabric"), gatewayCode("auth_login_required"));
  assert.equal(current.accountReads, current.input.settings.silent_acquire_attempts);
  assert.equal(current.silentCalls.length, 0);
  noInteractive(current);
});

test("SDK account unavailable errors invalidate the selected account before retrying", async () => {
  const current = setup();
  current.silent = async () => {
    if (current.silentCalls.length === 1) throw { kind: "account_unavailable" };
    return current.result();
  };
  assert.equal(await createAuthentication(current.input).acquire("powerbi"), "synthetic-token");
  assert.equal(current.silentCalls.length, 2);
  assert.equal(current.accountReads, 2);
  noInteractive(current);
});

test("an external selection change is rejected before another SDK call", async () => {
  const current = setup();
  const authentication = createAuthentication(current.input);
  assert.equal(await authentication.acquire("fabric"), "synthetic-token");
  current.selection.homeAccountId = "different-synthetic-account";
  await assert.rejects(authentication.acquire("powerbi"), gatewayCode("auth_selection_changed"));
  assert.equal(current.silentCalls.length, 1);
  assert.equal(current.accountReads, 1);
  noInteractive(current);
});

test("a selection read started before logout cannot resume acquisition after the selection generation changes", async () => {
  const current = setup();
  const selectionRead = deferred();
  const waiting = deferred();
  const initialSelection = structuredClone(current.selection);
  current.readSelection = async () => {
    if (current.selectionReads === 1) {
      waiting.resolve();
      return selectionRead.promise;
    }
    return structuredClone(current.selection);
  };
  const authentication = createAuthentication(current.input);
  const acquire = authentication.acquire("fabric");
  const rejected = assert.rejects(acquire, gatewayCode("auth_selection_changed"));
  await waiting.promise;
  assert.deepEqual(await authentication.logout(), { removed: true, browser_sign_out: false });
  selectionRead.resolve(initialSelection);
  await rejected;
  assert.equal(current.silentCalls.length, 0);
  assert.equal(current.removals, 1);
  assert.equal(current.selectionRemoves, 1);
  noInteractive(current);
});

test("active cancellation discards a late token and keeps later acquisitions out of the SDK until it settles", async () => {
  const current = setup();
  const started = deferred();
  const response = deferred();
  current.silent = async () => {
    if (current.silentCalls.length === 1) {
      started.resolve();
      return response.promise;
    }
    return current.result("recovered-token");
  };
  const authentication = createAuthentication(current.input);
  const caller = new AbortController();
  const acquire = authentication.acquire("fabric", caller.signal);
  const rejected = assert.rejects(acquire, gatewayCode("auth_cancelled"));
  await started.promise;
  caller.abort();
  await rejected;
  await assert.rejects(authentication.acquire("powerbi"), gatewayCode("auth_cache_busy"));
  assert.equal(current.silentCalls.length, 1);
  response.resolve(current.result("late-token-must-be-discarded"));
  await nextTurn();
  assert.equal(await authentication.acquire("powerbi"), "recovered-token");
  assert.equal(current.silentCalls.length, 2);
  noInteractive(current);
});

test("a failed runtime initialization is retried on the next acquisition", async () => {
  const current = setup();
  current.createRuntime = async () => {
    if (current.runtimeCalls === 1) throw new GatewayError("auth_cache_unavailable", "Synthetic runtime failure.");
    return current.runtime;
  };
  const authentication = createAuthentication(current.input);
  await assert.rejects(authentication.acquire("fabric"), gatewayCode("auth_cache_unavailable"));
  assert.equal(await authentication.acquire("fabric"), "synthetic-token");
  assert.equal(current.runtimeCalls, 2);
  assert.equal(current.accountReads, 1);
  assert.equal(current.silentCalls.length, 1);
  noInteractive(current);
});

test("silent results must retain the selected account and both expected tenant identities", async (context) => {
  for (const variant of ["account", "account-tenant", "result-tenant"]) {
    await context.test(variant, async () => {
      const current = setup();
      current.silent = async () => {
        const result = current.result();
        result.account = { ...result.account };
        if (variant === "account") result.account.homeAccountId = "unexpected-synthetic-account";
        if (variant === "account-tenant") result.account.tenantId = "33333333-3333-4333-8333-333333333333";
        if (variant === "result-tenant") result.tenantId = "33333333-3333-4333-8333-333333333333";
        return result;
      };
      await assert.rejects(createAuthentication(current.input).acquire("fabric"), gatewayCode(variant === "account" ? "auth_account_mismatch" : "auth_tenant_mismatch"));
      assert.equal(current.silentCalls.length, 1);
      noInteractive(current);
    });
  }
});

test("login keeps the resources that signed in and reports why a later one did not", async () => {
  const current = setup();
  current.selection = undefined;
  current.runtime.app.acquireTokenInteractive = async () => {
    current.interactiveCalls += 1;
    return current.result();
  };
  const refused = Object.assign(new Error("invalid_resource: AADSTS650057: Invalid resource. Trace ID: synthetic"), { errorCode: "invalid_resource" });
  const storage = current.input.settings.resources.onelake.scopes[0];
  current.silent = (request) => {
    if (request.scopes[0] === storage) throw refused;
    return current.result();
  };
  const reply = await createAuthentication(current.input).login();
  assert.equal(reply.complete, false);
  assert.equal(reply.account_selected, true);
  assert.equal(current.interactiveCalls, 1);
  assert.deepEqual(reply.resources, [
    { resource: "fabric", ready: true },
    { resource: "powerbi", ready: true },
    { resource: "onelake", ready: false, microsoft_error: "invalid_resource", microsoft_code: "AADSTS650057" },
    { resource: "sql", ready: true },
    { resource: "graph", ready: true },
  ]);
});

function signingIn(settings) {
  const current = setup(settings);
  current.selection = undefined;
  current.runtime.app.acquireTokenInteractive = async () => {
    current.interactiveCalls += 1;
    return current.result();
  };
  return current;
}

function withoutOptional() {
  const resources = Object.fromEntries(Object.entries(authenticationInput().settings.resources).filter(([, resource]) => resource.optional !== true));
  return { resources };
}

test("a login without the optional resource signs in the required ones, is complete and records nothing for it", async () => {
  const current = signingIn(withoutOptional());
  const authentication = createAuthentication(current.input);
  const reply = await authentication.login();
  assert.equal(reply.complete, true);
  assert.deepEqual(reply.resources.map((entry) => entry.resource), ["fabric", "powerbi", "onelake", "sql"]);
  assert.equal(current.grantWrites, 0);
  assert.deepEqual((await authentication.status()).optional_resources, {});
  assert.deepEqual(await authentication.optional(), {});
});

test("an optional resource that Microsoft refuses leaves the login complete and is reported as not ready", async () => {
  const current = signingIn();
  const optional = current.input.settings.resources.graph.scopes[0];
  const refused = Object.assign(new Error("consent_required: AADSTS65001: The user or administrator has not consented. Trace ID: synthetic"), { errorCode: "consent_required" });
  current.silent = (request) => {
    if (request.scopes[0] === optional) throw refused;
    return current.result();
  };
  const authentication = createAuthentication(current.input);
  const reply = await authentication.login();
  assert.equal(reply.complete, true);
  assert.deepEqual(reply.resources.at(-1), { resource: "graph", ready: false, microsoft_error: "consent_required", microsoft_code: "AADSTS65001" });
  assert.deepEqual(await authentication.optional(), {});
});

test("the scopes Microsoft grants for an optional resource are recorded at login and read back without a token request", async () => {
  const current = signingIn();
  const optional = current.input.settings.resources.graph.scopes[0];
  current.silent = (request) => ({ ...current.result(), scopes: request.scopes[0] === optional ? ["User.ReadBasic.All", "openid"] : ["synthetic.scope"] });
  const authentication = createAuthentication(current.input);
  const reply = await authentication.login();
  assert.equal(reply.complete, true);
  assert.equal(current.grantWrites, 1);
  const before = current.silentCalls.length;
  assert.deepEqual(await authentication.optional(), { graph: ["User.ReadBasic.All", "openid"] });
  assert.deepEqual((await authentication.status()).optional_resources, { graph: ["User.ReadBasic.All", "openid"] });
  assert.equal(current.silentCalls.length, before);
  assert.equal(current.interactiveCalls, 1);
});

test("a record of optional scopes made for another account is not read, and logout removes the record", async () => {
  const current = signingIn();
  current.silent = () => ({ ...current.result(), scopes: ["User.ReadBasic.All"] });
  const authentication = createAuthentication(current.input);
  await authentication.login();
  current.grants = { ...current.grants, selection: "another-account" };
  assert.deepEqual(await authentication.optional(), {});
  current.grants = { selection: selectionKey(current.selection), resources: { graph: ["User.ReadBasic.All"] } };
  assert.deepEqual(await authentication.optional(), { graph: ["User.ReadBasic.All"] });
  await authentication.logout();
  assert.equal(current.grants, undefined);
});

test("a consent login asks for consent once and signs the other resources in silently", async () => {
  const current = setup();
  current.selection = undefined;
  const prompts = [];
  current.runtime.app.acquireTokenInteractive = async (request) => {
    current.interactiveCalls += 1;
    prompts.push(request.prompt);
    return current.result();
  };
  const reply = await createAuthentication(current.input).login({ consent: true });
  assert.equal(reply.complete, true);
  assert.deepEqual(prompts, ["consent"]);
  assert.equal(current.silentCalls.length, Object.keys(current.input.settings.resources).length - 1);
});

test("login names the resource and the Microsoft error when the first sign-in fails", async () => {
  const current = setup();
  current.selection = undefined;
  current.runtime.app.acquireTokenInteractive = async () => {
    throw Object.assign(new Error("user_cancelled: synthetic"), { errorCode: "user_cancelled" });
  };
  await assert.rejects(createAuthentication(current.input).login(), (error) => {
    assert.equal(error.code, "auth_login_failed");
    assert.deepEqual(error.details, { resource: "fabric", microsoft_error: "user_cancelled" });
    assert.match(error.message, /for fabric .*\(user_cancelled\)/u);
    return true;
  });
});

test("invalid silent attempt limits are rejected at construction", () => {
  for (const silent_acquire_attempts of [0, -1, 1.5, Number.NaN]) {
    assert.throws(() => createAuthentication(authenticationInput({ silent_acquire_attempts })), gatewayCode("auth_configuration_invalid"));
  }
});

for (const [kind, graphScopes] of [
  ["groups and applications", ["https://graph.example.test/.default"]],
  ["people with optional additions", ["https://graph.example.test/User.ReadBasic.All"]],
]) {
  test(`sign-in scope isolation: Graph-only ${kind} excludes shared service consent scopes`, async () => {
    const current = signingIn();
    current.input.settings.resources.graph.scopes = graphScopes;
    current.input.consent_scopes = ["https://fabric.example.test/Item.ReadWrite.All", "https://sql.example.test/user_impersonation"];
    let requested;
    current.runtime.app.acquireTokenInteractive = async (request) => {
      requested = request;
      return { ...current.result(), scopes: graphScopes };
    };
    const reply = await createAuthentication(current.input).login({ resource: "graph", consent: true });
    assert.equal(reply.complete, true);
    assert.deepEqual(requested.scopes, graphScopes);
    assert.equal(requested.extraScopesToConsent, undefined);
    assert.equal(requested.prompt, "consent");
    assert.deepEqual(reply.resources, [{ resource: "graph", ready: true }]);
    assert.equal(current.silentCalls.length, 0);
  });
}

test("sign-in scope isolation: a static full login never appends explicit service consent scopes", async () => {
  const current = signingIn();
  current.input.consent_scopes = ["https://fabric.example.test/Item.ReadWrite.All", "https://sql.example.test/user_impersonation"];
  const requests = [];
  current.runtime.app.acquireTokenInteractive = async (request) => {
    requests.push(request);
    return current.result();
  };
  assert.equal((await createAuthentication(current.input).login()).complete, true);
  assert.equal(requests.length, 1);
  assert.match(requests[0].scopes[0], /\/\.default$/u);
  assert.equal(requests[0].extraScopesToConsent, undefined);
});

test("sign-in scope isolation: a dynamic full login preserves shared explicit consent without static scopes", async () => {
  const current = signingIn();
  const primary = "https://fabric.example.test/Item.ReadWrite.All";
  const extra = "https://sql.example.test/user_impersonation";
  current.input.settings.resources.fabric.scopes = [primary];
  current.input.consent_scopes = [primary, extra, "https://graph.example.test/.default"];
  let requested;
  current.runtime.app.acquireTokenInteractive = async (request) => {
    requested = request;
    return current.result();
  };
  assert.equal((await createAuthentication(current.input).login()).complete, true);
  assert.deepEqual(requested.scopes, [primary]);
  assert.deepEqual(requested.extraScopesToConsent, [extra]);
});

test("sign-in scope isolation: a later Graph interactive fallback excludes shared scopes", async () => {
  const current = signingIn();
  const primary = "https://fabric.example.test/Item.ReadWrite.All";
  current.input.settings.resources.fabric.scopes = [primary];
  current.input.consent_scopes = [primary, "https://sql.example.test/user_impersonation"];
  const graphScopes = current.input.settings.resources.graph.scopes;
  const requests = [];
  current.silent = (request) => {
    if (request.scopes[0] === graphScopes[0]) throw { kind: "interaction_required" };
    return current.result();
  };
  current.runtime.app.acquireTokenInteractive = async (request) => {
    requests.push(request);
    return current.result();
  };
  assert.equal((await createAuthentication(current.input).login()).complete, true);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].scopes, graphScopes);
  assert.equal(requests[1].extraScopesToConsent, undefined);
  assert.equal(requests[1].loginHint, current.account.username);
});

test("optional-token refresh: full login observes newly granted Graph scopes without logout", async () => {
  const current = signingIn();
  const oldScopes = ["https://graph.example.test/User.ReadBasic.All"];
  const grantedScopes = [...oldScopes, "https://graph.example.test/GroupMember.Read.All", "https://graph.example.test/Application.Read.All"];
  current.silent = (request) => ({
    ...current.result(),
    scopes: request.scopes[0] === current.input.settings.resources.graph.scopes[0]
      ? (request.forceRefresh === true ? grantedScopes : oldScopes) : request.scopes,
  });
  const authentication = createAuthentication(current.input);
  const reply = await authentication.login();
  assert.deepEqual(reply.granted_scopes.graph, grantedScopes);
  assert.deepEqual(await authentication.optional(), { graph: grantedScopes });
  assert.equal(current.silentCalls.at(-1).forceRefresh, true);
  assert.ok(current.silentCalls.slice(0, -1).every((request) => request.forceRefresh === undefined));
  assert.equal(current.selectionRemoves, 0);
  assert.equal(current.removals, 0);
  await authentication.acquire("graph");
  assert.equal(current.silentCalls.at(-1).forceRefresh, undefined);
});

const inspected = ["https://fabric.example.test/.default"];

function inspectionUntouched(current) {
  noInteractive(current);
  assert.equal(current.grantWrites, 0);
}

test("inspect asks Microsoft afresh, silently, and returns the scopes it granted without recording them", async () => {
  const current = setup();
  current.silent = () => ({ ...current.result(), scopes: ["Item.ReadWrite.All", "openid"] });
  const reply = await createAuthentication(current.input).inspect(inspected);
  assert.deepEqual(reply, { granted: ["Item.ReadWrite.All", "openid"] });
  assert.deepEqual(current.silentCalls.map((request) => [request.scopes, request.forceRefresh]), [[inspected, true]]);
  inspectionUntouched(current);
});

test("inspect reports consent Microsoft says is missing as not granted, with its codes", async () => {
  const current = setup();
  current.silent = () => {
    throw Object.assign(new Error("consent_required: AADSTS65001: The user or administrator has not consented. Trace ID: synthetic"), { errorCode: "consent_required", kind: "interaction_required" });
  };
  assert.deepEqual(await createAuthentication(current.input).inspect(inspected), { refused: "not_granted", microsoft_error: "consent_required", microsoft_code: "AADSTS65001" });
  assert.equal(current.silentCalls.length, 1);
  inspectionUntouched(current);
});

test("inspect reports any other interaction Microsoft wants as a reason, never as missing consent", async () => {
  const current = setup();
  current.silent = () => {
    throw Object.assign(new Error("interaction_required: AADSTS50076: Multi-factor authentication required. Trace ID: synthetic"), { errorCode: "interaction_required", kind: "interaction_required" });
  };
  assert.deepEqual(await createAuthentication(current.input).inspect(inspected), { refused: "interaction_required", microsoft_error: "interaction_required", microsoft_code: "AADSTS50076" });
  inspectionUntouched(current);
});

test("inspect without a signed-in account or configuration never starts the token runtime", async () => {
  const current = setup();
  current.selection = undefined;
  assert.deepEqual(await createAuthentication(current.input).inspect(inspected), { refused: "not_signed_in" });
  const { client_id: _client, ...unconfigured } = current.input;
  assert.deepEqual(await createAuthentication(unconfigured).inspect(inspected), { refused: "not_configured" });
  assert.equal(current.runtimeCalls, 0);
  inspectionUntouched(current);
});

test("inspect reports a cached account that is gone, and other failures, as reasons", async () => {
  const current = setup();
  current.lookup = () => null;
  assert.deepEqual(await createAuthentication(current.input).inspect(inspected), { refused: "account_unavailable" });
  assert.equal(current.silentCalls.length, 0);
  current.lookup = undefined;
  current.silent = () => {
    throw Object.assign(new Error("network_error: synthetic"), { errorCode: "network_error" });
  };
  assert.deepEqual(await createAuthentication(current.input).inspect(inspected), { refused: "token_unavailable", microsoft_error: "network_error" });
  inspectionUntouched(current);
});

test("failed login invalidates in-memory grants before validation and releases management exclusion", async () => {
  const current = setup();
  current.silent = async () => ({ ...current.result(), scopes: ["synthetic-scope"] });
  const authentication = createAuthentication(current.input);
  await authentication.acquire("fabric");
  const granted = authentication.granted("fabric");
  assert.deepEqual(granted, ["synthetic-scope"]);
  assert.equal(Object.isFrozen(granted), true);
  await assert.rejects(authentication.login({ resource: "unknown-resource" }), GatewayError);
  assert.equal(authentication.granted("fabric"), undefined);
  assert.equal(await authentication.acquire("fabric"), "synthetic-token");
  assert.equal(current.accountReads, 2);
});

test("logout invalidates grants and runtime while retaining the pinned account identity", async () => {
  const current = setup();
  current.silent = async () => ({ ...current.result(), scopes: ["synthetic-scope"] });
  const authentication = createAuthentication(current.input);
  const original = structuredClone(current.selection);
  await authentication.acquire("fabric");
  assert.deepEqual(authentication.granted("fabric"), ["synthetic-scope"]);
  await authentication.logout();
  assert.equal(authentication.granted("fabric"), undefined);
  current.selection = { ...original, homeAccountId: "different-synthetic-account" };
  await assert.rejects(authentication.acquire("fabric"), gatewayCode("auth_selection_changed"));
  current.selection = original;
  await authentication.acquire("fabric");
  assert.equal(current.runtimeCalls, 2);
  assert.equal(current.accountReads, 3);
});

test("active login excludes silent workflows and invalidates grants until the login result arrives", async () => {
  const current = setup();
  current.silent = async () => ({ ...current.result(), scopes: ["previous-scope"] });
  const started = deferred();
  const response = deferred();
  current.runtime.app.acquireTokenInteractive = async () => {
    started.resolve();
    return response.promise;
  };
  const authentication = createAuthentication(current.input);
  await authentication.acquire("fabric");
  const login = authentication.login({ resource: "fabric" });
  await started.promise;
  assert.equal(authentication.granted("fabric"), undefined);
  const reads = current.selectionReads;
  await assert.rejects(authentication.acquire("fabric"), gatewayCode("auth_operation_in_progress"));
  await assert.rejects(authentication.context(), gatewayCode("auth_operation_in_progress"));
  await assert.rejects(authentication.inspect(["scope"]), gatewayCode("auth_operation_in_progress"));
  assert.equal(current.selectionReads, reads + 1);
  response.resolve({ ...current.result(), scopes: ["new-scope"] });
  assert.equal((await login).complete, true);
  assert.deepEqual(authentication.granted("fabric"), ["new-scope"]);
  assert.equal((await authentication.context()).account_id, current.account.homeAccountId);
});
