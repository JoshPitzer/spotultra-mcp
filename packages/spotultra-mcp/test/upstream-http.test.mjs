import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import { GatewayError } from "@spotultra/gateway-core";
import { delay, legacyFixture, localServer, provider, sdkFixture, target, tool, waitFor } from "./upstream-http-fixture.mjs";

const test = (name, run) => nodeTest(name, { timeout: 6000 }, run);

function errorWith(code, details) {
  return (error) => {
    assert.ok(error instanceof GatewayError);
    assert.equal(error.code, code);
    if (details !== undefined) assert.deepEqual(error.details, details);
    return true;
  };
}

for (const code of ["auth_login_required", "auth_configuration_required"]) {
  test(`connection preserves ${code} before any network request`, async (t) => {
    const sentinel = new GatewayError(code, "Explicit local authentication fixture");
    const fetch = t.mock.method(globalThis, "fetch", async () => {
      throw new Error("Authentication regression attempted a network request");
    });
    const resources = [];
    const endpoint = "https://authentication-fixture.invalid/mcp";
    const upstream = provider({
      allowed_origins: [new URL(endpoint).origin],
      credentials: { acquire: async (resource) => {
        resources.push(resource);
        throw sentinel;
      } },
    });
    t.after(() => upstream.close());
    const selected = target(endpoint, { kind: "microsoft", resource: "fabric" });
    await assert.rejects(upstream.listTools(selected), (error) => {
      assert.equal(error, sentinel);
      return errorWith(code)(error);
    });
    assert.ok(resources.length > 0);
    assert.ok(resources.every((resource) => resource === "fabric"));
    assert.equal(fetch.mock.callCount(), 0);
  });
}

test("real SDK HTTP server discovers and executes a tool with local credentials unused", async (t) => {
  const fixture = await sdkFixture(t);
  let credentials = 0;
  const upstream = provider({ credentials: { acquire: async () => { credentials += 1; throw new Error("Local fixture must not acquire credentials"); } } });
  t.after(() => upstream.close());
  const definitions = await upstream.listTools(fixture.target);
  assert.deepEqual(definitions, [tool]);
  const result = await upstream.callTool(fixture.target, tool.name, { value: "local SDK round trip" }, undefined, definitions[0]);
  assert.deepEqual(result.content, [{ type: "text", text: "local SDK round trip" }]);
  assert.equal(fixture.state.calls, 1);
  assert.equal(credentials, 0);
  assert.deepEqual(fixture.state.methods, ["initialize", "notifications/initialized", "tools/list", "tools/call"]);
});

const upstreamBody = "fixture-upstream-body";

for (const fixtureCase of [
  { status: 401, code: "upstream_http_error", details: { http_status: 401, response_text: upstreamBody } },
  { status: 403, code: "upstream_http_error", details: { http_status: 403, response_text: upstreamBody } },
  { status: 403, code: "upstream_permission_required", challenge: 'Bearer error="insufficient_scope", scope="secret_scope", error_description="secret_description"' },
]) {
  test(`HTTP ${fixtureCase.status}${fixtureCase.challenge ? " insufficient scope" : ""} exposes a typed failure with the service's body and no challenge or endpoint`, async (t) => {
    const fixture = await localServer(t, async (_request, response) => {
      response.writeHead(fixtureCase.status, {
        "content-type": "text/plain",
        ...(fixtureCase.challenge ? { "www-authenticate": fixtureCase.challenge } : {}),
      });
      response.end(upstreamBody);
    });
    const upstream = provider();
    t.after(() => upstream.close());
    await assert.rejects(upstream.listTools(target(fixture.endpoint)), (error) => {
      errorWith(fixtureCase.code, fixtureCase.details)(error);
      const exposed = JSON.stringify({ message: error.message, details: error.details });
      assert.equal(exposed.includes(upstreamBody), fixtureCase.details !== undefined);
      assert.ok(!exposed.includes("secret_scope"));
      assert.ok(!exposed.includes("secret_description"));
      assert.ok(!exposed.includes(fixture.endpoint));
      return true;
    });
  });
}

test("a refused local connection returns a sanitized unavailable failure", async (t) => {
  const fixture = await localServer(t, async (_request, response) => response.end());
  await fixture.close();
  const upstream = provider();
  t.after(() => upstream.close());
  await assert.rejects(upstream.listTools(target(fixture.endpoint)), (error) => {
    errorWith("upstream_unavailable")(error);
    const exposed = JSON.stringify({ message: error.message, details: error.details });
    assert.ok(!exposed.includes(fixture.endpoint));
    assert.ok(!exposed.includes("ECONNREFUSED"));
    assert.deepEqual(error.details, { error_name: "TypeError", error_message: "fetch failed" });
    return true;
  });
});

test("caller cancellation does not replay a started tool and the same session remains usable", async (t) => {
  let release;
  const started = Promise.withResolvers();
  const fixture = await legacyFixture(t, {
    call: async (message, _state, signal) => {
      if (message.params.arguments?.value === "cancel") {
        started.resolve();
        const pending = Promise.withResolvers();
        release = pending.resolve;
        await Promise.race([pending.promise, new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }))]);
      }
      return { content: [{ type: "text", text: "completed" }] };
    },
  });
  const upstream = provider();
  t.after(() => upstream.close());
  const [definition] = await upstream.listTools(fixture.target);
  const caller = new AbortController();
  const operation = upstream.callTool(fixture.target, tool.name, { value: "cancel" }, caller.signal, definition);
  const rejected = assert.rejects(operation, errorWith("upstream_cancelled"));
  await started.promise;
  caller.abort();
  await rejected;
  release();
  const result = await upstream.callTool(fixture.target, tool.name, { value: "next" }, undefined, definition);
  assert.equal(result.content[0].text, "completed");
  assert.equal(fixture.state.calls, 2);
  assert.equal(fixture.state.initializations, 1);
  assert.ok(fixture.state.requests.filter((request) => request.method === "tools/call").every((request) => request.session === fixture.state.session));
});

for (const action of ["cancel", "close", "cancel and close"]) {
  test(`${action} immediately after admission prevents connection setup`, async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network request"); });
    const upstream = provider();
    t.after(() => upstream.close());
    const caller = new AbortController();
    const pending = upstream.listTools(target("http://127.0.0.1:8765/mcp"), caller.signal);
    if (action.includes("cancel")) caller.abort();
    if (action.includes("close")) void upstream.close();
    await assert.rejects(pending, {
      code: action.includes("cancel") ? "upstream_cancelled" : "upstream_closed",
      message: action.includes("cancel") ? "The upstream request was cancelled by its caller." : "The upstream provider has closed.",
    });
    assert.equal(fetch.mock.callCount(), 0);
  });
}

test("waiting requests run in order after a failure, and cancelling one removes only that request", async (t) => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const seen = [];
  const fixture = await legacyFixture(t, { async call(message) {
    const value = message.params.arguments.value;
    seen.push(value);
    if (value === "first") {
      started.resolve();
      await release.promise;
      return { rpcError: { code: -32602, message: "fixture refused" } };
    }
    return { content: [{ type: "text", text: value }] };
  } });
  const upstream = provider({ limits: { max_concurrent_requests: 1 } });
  t.after(() => upstream.close());
  const [definition] = await upstream.listTools(fixture.target);
  const run = (value, signal) => upstream.callTool(fixture.target, tool.name, { value }, signal, definition);
  const first = assert.rejects(run("first"), errorWith("upstream_protocol_error"));
  await started.promise;
  const caller = new AbortController();
  const second = run("second");
  const cancelled = assert.rejects(run("cancelled", caller.signal), errorWith("upstream_cancelled"));
  const third = run("third");
  caller.abort();
  try {
    await cancelled;
    assert.deepEqual(seen, ["first"]);
  } finally {
    release.resolve();
  }
  await first;
  assert.deepEqual((await Promise.all([second, third])).map((r) => r.content[0].text), ["second", "third"]);
  assert.deepEqual(seen, ["first", "second", "third"]);
});

test("closing the provider settles queued calls without sending them", async (t) => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const fixture = await legacyFixture(t, { async call() {
    started.resolve();
    await release.promise;
    return { content: [] };
  } });
  const upstream = provider({ limits: { max_concurrent_requests: 1 } });
  t.after(() => upstream.close());
  const run = () => upstream.callTool(fixture.target, tool.name, {}, undefined, tool);
  const active = assert.rejects(run());
  await started.promise;
  const pending = [assert.rejects(run(), errorWith("upstream_closed")), assert.rejects(upstream.listTools(fixture.target), errorWith("upstream_closed"))];
  const closing = upstream.close();
  try {
    await Promise.all(pending);
  } finally {
    release.resolve();
  }
  await Promise.all([active, closing]);
  assert.equal(fixture.state.calls, 1);
  assert.equal(fixture.state.lists, 0);
});

for (const fixtureCase of [
  {
    name: "a protocol error after execution",
    response: { rpcError: { code: -32602, message: "fixture-protocol-error", data: { reason: { nested: ["kept"] } } } },
    definition: tool,
    details: { protocol_code: -32602, protocol_message: "fixture-protocol-error", protocol_data: { reason: { nested: ["kept"] } } },
  },
  {
    name: "output schema validation after execution",
    response: { content: [], structuredContent: { value: 7 } },
    definition: { ...tool, outputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false } },
    details: { protocol_code: -32602, protocol_message: "Structured content does not match the tool's output schema: data/value must be string" },
  },
]) {
  test(`${fixtureCase.name} executes once and retains the same session`, async (t) => {
    const fixture = await legacyFixture(t, { tool: fixtureCase.definition, call: async () => fixtureCase.response });
    const upstream = provider();
    t.after(() => upstream.close());
    const [definition] = await upstream.listTools(fixture.target);
    await assert.rejects(upstream.callTool(fixture.target, tool.name, {}, undefined, definition), (error) => {
      errorWith("upstream_protocol_error", fixtureCase.details)(error);
      assert.ok(!error.message.includes("fixture-protocol-error"));
      return true;
    });
    assert.equal(fixture.state.calls, 1);
    assert.deepEqual(await upstream.listTools(fixture.target), [fixtureCase.definition]);
    assert.equal(fixture.state.initializations, 1);
    assert.equal(fixture.state.calls, 1);
    assert.ok(fixture.state.requests.filter((request) => request.method === "tools/list").every((request) => request.session === fixture.state.session));
  });
}

test("raw upstream isError tool result is preserved without replay", async (t) => {
  const response = { isError: true, content: [{ type: "text", text: "Local upstream tool reported failure" }] };
  const fixture = await legacyFixture(t, { call: async () => response });
  const upstream = provider();
  t.after(() => upstream.close());
  const [definition] = await upstream.listTools(fixture.target);
  assert.deepEqual(await upstream.callTool(fixture.target, tool.name, {}, undefined, definition), response);
  assert.equal(fixture.state.calls, 1);
});

test("standalone SSE stays open without reconnect and closes with the pool", async (t) => {
  const fixture = await legacyFixture(t, { sse: true });
  const upstream = provider({ limits: { idle_timeout_ms: 5000 } });
  t.after(() => upstream.close());
  assert.equal((await upstream.listTools(fixture.target))[0].name, tool.name);
  await waitFor(() => fixture.state.sseOpened === 1, "Standalone SSE stream was not opened");
  await delay(300);
  assert.equal(fixture.state.sseOpened, 1);
  assert.equal(fixture.state.sseClosed, 0);
  assert.equal((await upstream.listTools(fixture.target))[0].name, tool.name);
  assert.equal(fixture.state.initializations, 1);
  await upstream.close();
  await waitFor(() => fixture.state.sseClosed === 1, "Pool close did not close the standalone SSE stream");
  assert.equal(fixture.state.sseOpened, 1);
  await assert.rejects(upstream.listTools(fixture.target), errorWith("upstream_closed"));
});

for (const fixtureCase of [
  { name: "repeated pagination cursors", code: "upstream_catalog_cycle", limits: {}, list: () => ({ tools: [], nextCursor: "repeat" }), requests: 2 },
  { name: "catalog page limit", code: "upstream_catalog_too_large", limits: { max_catalog_pages: 2 }, list: (_message, state) => ({ tools: [], nextCursor: `page-${state.lists}` }), requests: 2 },
  { name: "catalog item limit", code: "upstream_catalog_too_large", limits: { max_tools: 1 }, list: () => ({ tools: [tool, { ...tool, name: "second" }] }), requests: 1 },
  { name: "duplicate catalog names", code: "upstream_catalog_invalid", limits: {}, list: () => ({ tools: [tool, tool] }), requests: 1 },
]) {
  test(`${fixtureCase.name} are bounded and leave the session usable`, async (t) => {
    let invalid = true;
    const fixture = await legacyFixture(t, { list: (...args) => invalid ? fixtureCase.list(...args) : { tools: [tool] } });
    const upstream = provider({ limits: fixtureCase.limits });
    t.after(() => upstream.close());
    await assert.rejects(upstream.listTools(fixture.target), errorWith(fixtureCase.code));
    assert.equal(fixture.state.lists, fixtureCase.requests);
    invalid = false;
    assert.deepEqual(await upstream.listTools(fixture.target), [tool]);
    assert.equal(fixture.state.initializations, 1);
    if (fixtureCase.code === "upstream_catalog_cycle") {
      assert.equal(fixture.state.requests.find((request) => request.params?.cursor)?.params.cursor, "repeat");
    }
  });
}

