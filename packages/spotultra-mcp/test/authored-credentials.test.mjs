import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { GatewayError } from "@spotultra/gateway-core";
import { apiOperationsServer } from "@spotultra/server-api-operations";
import { cliServer } from "@spotultra/server-cli";
import { createAuthoredCredentialAdapter } from "../dist/credentials/authored.js";
import { authoredInput } from "../dist/composition/authored.js";
import { availableDataPaths } from "../dist/data/setup.js";

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const failures = settings.authored_composition.errors;
const identity = { tenant_id: "Tenant", account_id: "Account" };
const resource = "resource";
const directory = settings.directory_lookup.resource;
const granted = ["scope"];
const selected = { failure: (code, message) => Object.assign(new Error(message), { code, server: true }) };
const refused = (failure) => (error) => error.server === true && error.code === failure.code && error.message === failure.message;

function setup() {
  const calls = [];
  const configuration = {
    settings,
    entry_path: "/program/cli.mjs",
    authentication: { directory_lookup: ["users"] },
    lookup_kinds: { users: ["User.ReadBasic.All"], groups: ["GroupMember.Read.All"] },
    sign_in: { consent_scopes: ["consent"], settings: { resources: { [directory]: {} } } },
  };
  const authentication = {
    async context(signal) { calls.push(["context", signal]); return identity; },
    async acquire(target, signal) { calls.push(["delegated", target, signal]); return "delegated-token"; },
    granted(target) { calls.push(["granted", target]); return granted; },
    async optional() { calls.push(["optional"]); return { [resource]: granted, [directory]: ["https://graph.microsoft.com/User.ReadBasic.All", "GroupMember.Read.All", "openid"] }; },
  };
  const applicationAuthentication = {
    context() { calls.push(["application-context"]); return { tenant_id: identity.tenant_id, client_id: "client" }; },
    async acquire(target, signal) { calls.push(["application", target, signal]); return "application-token"; },
  };
  const adapter = createAuthoredCredentialAdapter({ configuration, authentication, applicationAuthentication });
  return { adapter, credentials: adapter.credentialsFor(selected), invocation: adapter.invocationFor(selected), configuration, authentication, applicationAuthentication, calls };
}

test("invocation preserves identity and the signal, and adapts errors for each selected server", async () => {
  const fixture = setup();
  const signal = new AbortController().signal;
  assert.equal(await fixture.invocation(signal), identity);
  assert.deepEqual(fixture.calls, [["context", signal]]);
  for (const server of [apiOperationsServer, cliServer]) {
    for (const error of [new GatewayError("cancelled", "cancelled by caller"), new Error("private detail")]) {
      fixture.authentication.context = async () => { throw error; };
      const expected = error instanceof GatewayError ? error : failures.identity_unavailable;
      await assert.rejects(fixture.adapter.invocationFor(server)(signal), (failure) => {
        assert.deepEqual(server.reason(failure), { code: expected.code, message: expected.message });
        return true;
      });
    }
  }
});

for (const method of ["acquire", "acquireApplication"]) {
  const application = method === "acquireApplication";
  const tokenCall = application ? "application" : "delegated";
  const before = application ? failures.account_changed_for_application : failures.account_changed;
  const after = application ? failures.account_changed_during_application_token : failures.account_changed_during_token;

  test(`${method} checks identity before and after acquiring, forwarding the same signal`, async () => {
    const { credentials, calls } = setup();
    const signal = new AbortController().signal;
    assert.equal(await credentials[method](resource, { ...identity }, signal), `${tokenCall}-token`);
    assert.deepEqual(calls, [["context", signal], ...(application ? [["application-context"]] : []), [tokenCall, resource, signal], ["context", signal]]);
  });

  for (const field of ["account_id", "tenant_id"]) {
    for (const during of [false, true]) {
      test(`${method} refuses a case change in ${field} ${during ? "during" : "before"} token acquisition`, async () => {
        const { credentials, authentication, calls } = setup();
        let checks = 0;
        authentication.context = async (signal) => {
          calls.push(["context", signal]);
          return ++checks === 1 && during ? identity : { ...identity, [field]: identity[field].toLowerCase() };
        };
        await assert.rejects(credentials[method](resource, identity), refused(during ? after : before));
        assert.deepEqual(calls.map(([name]) => name), during ? ["context", ...(application ? ["application-context"] : []), tokenCall, "context"] : ["context"]);
      });
    }
  }

  test(`${method} translates token failures without a later identity check, including cancellation`, async () => {
    for (const error of [new GatewayError("cancelled", "cancelled by caller"), new Error("private detail")]) {
      const { credentials, authentication, applicationAuthentication, calls } = setup();
      const provider = application ? applicationAuthentication : authentication;
      provider.acquire = async (target, signal) => { calls.push([tokenCall, target, signal]); throw error; };
      const controller = new AbortController();
      controller.abort();
      const expected = error instanceof GatewayError ? error : failures.identity_unavailable;
      await assert.rejects(credentials[method](resource, identity, controller.signal), application ? refused(expected) : (failure) => {
        assert.deepEqual([failure.server, failure.code], [true, expected.code]);
        assert.ok(failure.message.endsWith(expected.message));
        assert.match(failure.message, /sign-in resource resource,.* node \/program\/cli\.mjs auth login --resource resource --consent;/u);
        return true;
      });
      assert.deepEqual(calls, [["context", controller.signal], ...(application ? [["application-context"]] : []), [tokenCall, resource, controller.signal]]);
    }
  });

  test(`${method} translates identity errors both before and after token acquisition`, async () => {
    for (const during of [false, true]) {
      for (const error of [new GatewayError("cancelled", "identity cancelled"), new Error("private detail")]) {
        const { credentials, authentication, calls } = setup();
        let checks = 0;
        authentication.context = async () => {
          calls.push(["context"]);
          if (++checks === 1 && during) return identity;
          throw error;
        };
        const expected = error instanceof GatewayError ? error : failures.identity_unavailable;
        await assert.rejects(credentials[method](resource, identity), refused(expected));
        assert.deepEqual(calls.map(([name]) => name), during ? ["context", ...(application ? ["application-context"] : []), tokenCall, "context"] : ["context"]);
      }
    }
  });
}

test("application tenant comparison is case sensitive and precedes token acquisition", async () => {
  const { credentials, applicationAuthentication, calls } = setup();
  applicationAuthentication.context = () => { calls.push(["application-context"]); return { tenant_id: identity.tenant_id.toLowerCase() }; };
  await assert.rejects(credentials.acquireApplication(resource, identity), refused(failures.application_tenant_mismatch));
  assert.deepEqual(calls.map(([name]) => name), ["context", "application-context"]);
});

test("an absent application context still attempts acquisition and translates its failure", async () => {
  const { credentials, applicationAuthentication, calls } = setup();
  applicationAuthentication.context = () => { calls.push(["application-context"]); return undefined; };
  assert.equal(await credentials.acquireApplication(resource, identity), "application-token");
  calls.length = 0;
  const error = new GatewayError("not_configured", "application unavailable");
  applicationAuthentication.acquire = async () => { calls.push(["application"]); throw error; };
  await assert.rejects(credentials.acquireApplication(resource, identity), refused(error));
  assert.deepEqual(calls.map(([name]) => name), ["context", "application-context", "application"]);
});

test("grants are unavailable without consent or with another account or tenant", async () => {
  const { credentials, configuration, authentication, calls } = setup();
  configuration.sign_in.consent_scopes = [];
  assert.equal(await credentials.granted(resource, identity), undefined);
  assert.deepEqual(calls, []);
  configuration.sign_in.consent_scopes = ["consent"];
  for (const field of ["account_id", "tenant_id"]) {
    authentication.context = async () => { calls.push(["context"]); return { ...identity, [field]: "different" }; };
    assert.equal(await credentials.granted(resource, identity), undefined);
  }
  assert.deepEqual(calls, [["context"], ["context"]]);
  authentication.context = async (signal) => { calls.push(["context", signal]); return { ...identity }; };
  assert.equal(await credentials.granted(resource, identity), granted);
  assert.deepEqual(calls.slice(2), [["context", undefined], ["granted", resource]]);
});

test("optional scopes preserve other resources and filter directory scopes to enabled chosen kinds", async () => {
  const { credentials, configuration, authentication } = setup();
  assert.equal(await credentials.optional(resource), granted);
  assert.equal(await credentials.optional("missing"), undefined);
  assert.deepEqual(await credentials.optional(directory), ["https://graph.microsoft.com/User.ReadBasic.All"]);
  configuration.authentication.directory_lookup = ["groups"];
  assert.deepEqual(await credentials.optional(directory), ["GroupMember.Read.All"]);
  configuration.authentication.directory_lookup = [];
  assert.equal(await credentials.optional(directory), undefined);
  configuration.authentication.directory_lookup = ["users"];
  delete configuration.sign_in.settings.resources[directory];
  assert.equal(await credentials.optional(directory), undefined);
  configuration.sign_in.settings.resources[directory] = {};
  authentication.optional = async () => ({});
  assert.equal(await credentials.optional(directory), undefined);
});

test("error translation stays at the existing boundaries for grants, optional scopes and application context", async () => {
  const { credentials, authentication, applicationAuthentication, calls } = setup();
  const error = new Error("provider failure");
  authentication.context = async () => { throw error; };
  await assert.rejects(credentials.granted(resource, identity), refused(failures.identity_unavailable));
  authentication.context = async () => identity;
  authentication.granted = () => { throw error; };
  authentication.optional = async () => { throw error; };
  applicationAuthentication.context = () => { throw error; };
  await assert.rejects(credentials.granted(resource, identity), (failure) => failure === error);
  await assert.rejects(credentials.optional(directory), (failure) => failure === error);
  await assert.rejects(credentials.acquireApplication(resource, identity), (failure) => failure === error);
  assert.deepEqual(calls, []);
});

test("composition passes compatible adapter interfaces to both authored server packages", async () => {
  const { adapter } = setup();
  const paths = await availableDataPaths(process.cwd(), "server", settings.data);
  const upstreamTools = { call: async () => ({}) };
  for (const server of [apiOperationsServer, cliServer]) {
    const credentials = adapter.credentialsFor(server);
    const input = authoredInput(server, paths, "corpus", adapter.invocationFor(server), credentials, failures.takes_invalid, () => undefined, upstreamTools);
    assert.equal(Object.hasOwn(input, "upstream_tools"), false);
    const taking = { ...server, takes: { ...server.takes, upstream_tools: true } };
    assert.equal(authoredInput(taking, paths, "corpus", adapter.invocationFor(server), credentials, failures.takes_invalid, () => undefined, upstreamTools).upstream_tools, upstreamTools);
    assert.equal(await input.invocation(), identity);
    assert.equal(await input.credentials.acquire(resource, identity), "delegated-token");
    assert.deepEqual(Object.keys(input.credentials).sort(), [...new Set(["acquire", ...server.takes.credentials])].sort());
    for (const name of server.takes.credentials) assert.equal(input.credentials[name], credentials[name]);
  }
});
