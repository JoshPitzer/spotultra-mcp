import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as gatewayCore from "@spotultra/gateway-core";
import * as authenticationModule from "@spotultra/authentication";
import * as upstreamMcp from "@spotultra/upstream-mcp";
import { loadConfiguration } from "../dist/configuration/load.js";
import { apiOperationsServer } from "@spotultra/server-api-operations";

let upstream;
let hosted;
let state;
mock.module("@spotultra/authentication", { namedExports: { ...authenticationModule, createAuthentication: (...args) => {
  const authentication = authenticationModule.createAuthentication(...args);
  return state?.authenticationFailure === undefined ? authentication : { ...authentication, status: async () => { throw state.authenticationFailure; } };
} } });
mock.module("@spotultra/gateway-core", { namedExports: { ...gatewayCore, createGateway(input) { upstream = input.upstream; return { execute: async () => ({}) }; } } });
mock.module("@spotultra/upstream-mcp", { namedExports: { ...upstreamMcp, createUpstreamProvider: (input) => {
  const kind = input.authorize_private_request === undefined ? "microsoft" : "spotultra";
  const used = (operation) => (...args) => { state.used.push(kind); return state[operation](...args); };
  return { listTools: used("list"), callTool: used("call"), close: () => state.close(kind) };
} } });
mock.module("../dist/composition/discovery.js", { namedExports: { createEndpointDiscovery: () => ({
  resolve: (...args) => state.resolve(...args), forget: (target) => state.forgotten.push(target),
}) } });
mock.module("../dist/composition/hosted.js", { namedExports: { createHostedServerStarter: () => (entry) => {
  hosted = entry;
  state.starts++;
  return state.start(entry);
} } });
const { createApplication } = await import("../dist/composition/application.js");

async function fixture(t, closeError, authenticationFailure) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "spotultra-provider-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, { home: join(root, "state"), data_home: join(root, "spotultra-data"), profile: join(root, "profile.json") });
  await mkdir(config.data_home);
  state = { authenticationFailure, starts: 0, used: [], forgotten: [], resolve: async (target) => target, list: async () => [], call: async () => ({}), close: async () => {}, start: async () => { throw new Error("unexpected start"); } };
  hosted = undefined;
  const application = await createApplication({ ...config, settings: { ...config.settings, direct_host: { ...config.settings.direct_host, servers: [] } } });
  t.after(() => closeError === undefined ? application.close() : assert.rejects(application.close(), (error) => error instanceof AggregateError && error.errors.includes(closeError)));
  const target = (id, kind = config.settings.upstream_transport.private_kind) => ({ definition: { id, kind, endpoint: "unbound" }, context: { item: "one" }, endpoint: "unbound", connection_key: "original" });
  return { config, application, target };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function started(events = []) {
  return { host: { endpoint: "http://127.0.0.1:1234/mcp", close: async () => { events.push("host"); } }, server: { close: async () => { events.push("server"); } }, credential: "secret" };
}

test("provider startup is lazy and forwards resolved targets, caller cancellation and tool definitions", async (t) => {
  const { target } = await fixture(t);
  assert.equal(state.starts, 0);
  const original = target("remote", "microsoft");
  const resolved = { ...original, endpoint: "https://example.invalid/mcp" };
  const signal = new AbortController().signal;
  state.resolve = async (value, cancellation) => { assert.equal(value, original); assert.equal(cancellation, signal); return resolved; };
  const tools = [];
  state.list = async (...args) => { assert.deepEqual(args, [resolved, signal]); return tools; };
  assert.equal(await upstream.listTools(original, signal), tools);
  const input = { nested: { value: "ordinary" } };
  const definition = { name: "tool", inputSchema: {} };
  const result = {};
  state.call = async (...args) => { assert.deepEqual(args, [resolved, "tool", input, signal, definition]); return result; };
  assert.equal(await upstream.callTool(original, "tool", input, signal, definition), result);
  assert.deepEqual(state.forgotten, []);
  assert.deepEqual(state.used, ["microsoft", "microsoft"]);
});

test("provider forgets the original target on resolution, startup and client failures, including cancellation", async (t) => {
  const { target, config } = await fixture(t);
  const remote = target("remote", "microsoft");
  const failure = new Error("fixture failure");
  state.resolve = async () => { throw failure; };
  await assert.rejects(upstream.listTools(remote), (error) => error === failure);
  state.resolve = async (value) => value;
  state.call = async () => { throw failure; };
  await assert.rejects(upstream.callTool(remote, "tool", {}), (error) => error === failure);
  const privateTarget = target(config.settings.authored_servers["api-operations"].id);
  state.start = async () => { throw failure; };
  await assert.rejects(upstream.listTools(privateTarget), (error) => error === failure);
  const unknown = target("missing");
  await assert.rejects(upstream.listTools(unknown), { code: config.settings.authored_composition.errors.no_factory.code });
  const pending = deferred();
  state.start = () => pending.promise;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(upstream.listTools(privateTarget, controller.signal), { code: upstreamMcp.lifecycleConfig.errors.codes.cancelled });
  pending.resolve(started());
  const active = deferred();
  state.start = () => active.promise;
  const cancellation = new AbortController();
  const listing = upstream.listTools(privateTarget, cancellation.signal);
  cancellation.abort();
  await assert.rejects(listing, { code: upstreamMcp.lifecycleConfig.errors.codes.cancelled });
  active.resolve(started());
  assert.deepEqual(state.forgotten, [remote, remote, privateTarget, unknown, privateTarget, privateTarget]);
});

test("private selection rewrites the endpoint and expands arguments while carrying the authored spooled member", async (t) => {
  const { config, application, target } = await fixture(t);
  const ready = started();
  state.start = async () => ready;
  state.resolve = async () => { throw new Error("private target must not use discovery"); };
  const original = target(config.settings.authored_servers["api-operations"].id);
  const [tool, member] = Object.entries(apiOperationsServer.spooled)[0];
  const writer = await application.spool.open();
  assert.ok(writer);
  await writer.write(Buffer.from("expanded content"));
  await writer.end();
  const scope = application.spool.scope(1, [writer.path]);
  state.call = async (selected, name, args, signal, definition) => {
    assert.equal(name, tool);
    assert.deepEqual(selected, { definition: { ...original.definition, endpoint: ready.host.endpoint }, context: original.context, endpoint: ready.host.endpoint, connection_key: config.settings.authored_composition.connection_key.replace("{key}", original.connection_key).replace("{endpoint}", ready.host.endpoint) });
    assert.deepEqual(args, { [member]: writer.path, other: { value: "expanded content" } });
    assert.equal(signal, undefined);
    assert.equal(definition, undefined);
    return {};
  };
  await application.spool.within(scope, () => upstream.callTool(original, tool, { [member]: writer.path, other: { value: writer.path } }));
  state.call = async (_selected, _name, args) => { assert.deepEqual(args, { value: "expanded content" }); return {}; };
  await application.spool.within(scope, () => upstream.callTool(original, "ordinary", { value: writer.path }));
  await rm(writer.path);
  await assert.rejects(application.spool.within(scope, () => upstream.callTool(original, "ordinary", { value: writer.path })), { code: "spooled_missing" });
  assert.deepEqual(state.forgotten, [original]);
  assert.deepEqual(state.used, ["spotultra", "spotultra"]);
  await application.spool.settle(scope);
});

test("close stops selection immediately, waits for initialization, then closes servers and hosts and aggregates failures", async (t) => {
  const failure = new Error("close failed");
  const { config, application, target } = await fixture(t, failure);
  const events = [];
  const pending = deferred();
  const clientClosed = deferred();
  const ready = started(events);
  ready.server.close = async () => { events.push("server"); throw failure; };
  state.start = (entry) => { entry.initializing = pending.promise.then(() => { entry.started = ready; return ready; }); return entry.initializing; };
  state.close = async (kind) => { events.push(kind); await clientClosed.promise; };
  const original = target(config.settings.authored_servers["api-operations"].id);
  const listing = upstream.listTools(original);
  const closing = application.close();
  assert.equal(application.close(), closing);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["microsoft", "spotultra"]);
  await assert.rejects(upstream.listTools(original), { code: config.settings.authored_composition.errors.closing.code });
  pending.resolve();
  await listing;
  assert.deepEqual(events, ["microsoft", "spotultra"]);
  clientClosed.resolve();
  await assert.rejects(closing, (error) => error instanceof AggregateError && error.errors[0] === failure && error.message === config.settings.authored_composition.errors.close_incomplete.message);
  assert.deepEqual(events, ["microsoft", "spotultra", "server", "host"]);
  assert.equal(hosted.started, undefined);
  assert.equal(hosted.initializing, undefined);
});

test("application tolerates startup authentication failure but propagates live status failure", async (t) => {
  const failure = new Error("authentication unavailable");
  const { application } = await fixture(t, undefined, failure);
  await assert.rejects(application.status(), (error) => error === failure);
});
