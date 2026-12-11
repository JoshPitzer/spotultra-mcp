import assert from "node:assert/strict";
import transportSettings from "./fixtures/transport.json" with { type: "json" };
import test from "node:test";
import { GatewayError } from "@spotultra/gateway-core";
import { Agent } from "undici";
import { createUpstreamFetch, withCallSignal } from "../dist/transports/streamable-http/fetch.js";
import { admittedEndpoint } from "../dist/transports/streamable-http/admission.js";

const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
test.after(() => dispatcher.close());

function selected(kind = "spotultra", resource = null) {
  const endpoint = kind === "spotultra" ? "http://127.0.0.1:8765/mcp" : "https://microsoft-fixture.invalid/mcp";
  return {
    endpoint,
    connection_key: endpoint,
    definition: { id: "fixture", kind, resource, endpoint, name: "Fixture", description: "Fixture", context: [], keywords: [], requirements: [] },
  };
}

test("endpoint admission uses the private kind supplied by composition", () => {
  const privateKind = "fixture-private-kind";
  const target = selected();
  const configured = { ...target, definition: { ...target.definition, kind: privateKind } };
  const hosts = new Set([new URL(target.endpoint).hostname]);
  assert.equal(admittedEndpoint(configured, new Set(), hosts, privateKind).href, target.endpoint);
  assert.throws(() => admittedEndpoint(target, new Set(), hosts, privateKind), GatewayError);
});

function transport(target, overrides = {}) {
  return createUpstreamFetch({
    target,
    endpoint: new URL(target.endpoint),
    credentials: { acquire: async () => { throw new Error("Unexpected Microsoft credential request"); } },
    transport: transportSettings,
    dispatcher,
    lifetime: new AbortController().signal,
    ...overrides,
  });
}

test("private requests use their injected instance credential and never Microsoft tokens", async (t) => {
  const target = selected();
  let authorizations = 0;
  const fetch = t.mock.method(globalThis, "fetch", async (_request, init) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.get("authorization"), "Bearer private-instance-token");
    assert.equal(headers.has("cookie"), false);
    assert.equal(headers.has("proxy-authorization"), false);
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    return new Response(null, { status: 204 });
  });
  const request = transport(target, { authorize_private_request: async (received, signal) => {
    assert.equal(received, target);
    assert.equal(signal.aborted, false);
    authorizations += 1;
    return "private-instance-token";
  } });
  await request(target.endpoint, { headers: { Authorization: "Bearer caller-token", Cookie: "secret", "Proxy-Authorization": "secret" } });
  await request(target.endpoint, { method: "GET" });
  assert.equal(authorizations, 2);
  assert.equal(fetch.mock.callCount(), 2);
});

test("private authentication is required before any network dispatch", async (t) => {
  const target = selected();
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network request"); });
  await assert.rejects(transport(target)(target.endpoint), { code: "upstream_private_auth_required" });
  assert.equal(fetch.mock.callCount(), 0);
});

test("invalid private credentials cannot become request headers", async (t) => {
  const target = selected();
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network request"); });
  for (const token of ["", "contains space", "header\r\ninjection", "x".repeat(4097), undefined, null]) {
    const request = transport(target, { authorize_private_request: async () => token });
    await assert.rejects(request(target.endpoint), { code: "upstream_private_auth_invalid" });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("private credential failures are sanitized and typed safe failures retain their cause", async (t) => {
  const target = selected();
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network request"); });
  const unavailable = transport(target, { authorize_private_request: async () => { throw new Error("secret-private-diagnostic"); } });
  await assert.rejects(unavailable(target.endpoint), (error) => {
    assert.equal(error.code, "upstream_private_auth_unavailable");
    assert.equal(error.message.includes("secret-private-diagnostic"), false);
    return true;
  });
  const sentinel = new GatewayError("private_fixture_refused", "Synthetic safe refusal.");
  const refused = transport(target, { authorize_private_request: async () => { throw sentinel; } });
  await assert.rejects(refused(target.endpoint), (error) => error === sentinel);
  assert.equal(fetch.mock.callCount(), 0);
});

test("private credential waiting honors caller cancellation without dispatch", async (t) => {
  const target = selected();
  const caller = new AbortController();
  const entered = Promise.withResolvers();
  let authorizationSignal;
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network request"); });
  const request = transport(target, { authorize_private_request: async (_target, signal) => {
    authorizationSignal = signal;
    entered.resolve();
    return new Promise(() => {});
  } });
  const pending = request(target.endpoint, { signal: caller.signal });
  const rejected = assert.rejects(pending, { code: "upstream_cancelled" });
  await entered.promise;
  caller.abort();
  await rejected;
  assert.equal(authorizationSignal.aborted, true);
  assert.equal(fetch.mock.callCount(), 0);
});

test("private endpoints refuse Microsoft resource bindings", async (t) => {
  const target = selected("spotultra", "fabric");
  let authorizations = 0;
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network request"); });
  const request = transport(target, { authorize_private_request: async () => { authorizations += 1; return "private-token"; } });
  await assert.rejects(request(target.endpoint), { code: "upstream_credential_binding_refused" });
  assert.equal(authorizations, 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test("Microsoft and public upstreams never use the private credential supplier", async (t) => {
  const resources = [];
  let privateAuthorizations = 0;
  const expectedHeaders = ["Bearer microsoft-resource-token", null];
  t.mock.method(globalThis, "fetch", async (_request, init) => {
    assert.equal(new Headers(init.headers).get("authorization"), expectedHeaders.shift());
    return new Response(null, { status: 204 });
  });
  const overrides = {
    credentials: { acquire: async (resource) => { resources.push(resource); return "microsoft-resource-token"; } },
    authorize_private_request: async () => { privateAuthorizations += 1; return "private-instance-token"; },
  };
  const authenticated = selected("microsoft", "fabric");
  await transport(authenticated, overrides)(authenticated.endpoint);
  const anonymous = selected("microsoft", null);
  await transport(anonymous, overrides)(anonymous.endpoint);
  assert.deepEqual(resources, ["fabric"]);
  assert.equal(privateAuthorizations, 0);
});

test("two active private calls keep independent cancellation signals", async (t) => {
  const target = selected();
  const entered = Promise.withResolvers();
  const responses = [];
  t.mock.method(globalThis, "fetch", (_request, init) => {
    const response = Promise.withResolvers();
    responses.push({ signal: init.signal, response });
    if (responses.length === 2) entered.resolve();
    return response.promise;
  });
  const request = transport(target, { authorize_private_request: async () => "fixture-token" });
  const first = new AbortController();
  const second = new AbortController();
  const start = (signal) => withCallSignal(signal, () => request(target.endpoint));
  const cancelled = assert.rejects(start(first.signal));
  const completed = start(second.signal);
  await entered.promise;
  first.abort();
  await cancelled;
  assert.deepEqual(responses.map(({ signal }) => signal.aborted), [true, false]);
  responses[0].response.resolve(new Response(null, { status: 204 }));
  responses[1].response.resolve(new Response("second response"));
  assert.equal(await (await completed).text(), "second response");
});

test("a Microsoft endpoint can return a complete reply with a declared length above eight MiB", async (t) => {
  const target = selected("microsoft");
  const payload = Buffer.alloc(8 * 1024 * 1024 + 1, 97);
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(payload, { headers: { "content-length": String(payload.length) } }));
  const response = await transport(target)(target.endpoint);
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(payload));
  assert.equal(fetch.mock.callCount(), 1);
});

test("an interrupted response fails its reader without replaying the request", async (t) => {
  const target = selected("microsoft");
  let source;
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    start(controller) {
      source = controller;
      controller.enqueue(Buffer.from("partial reply"));
    },
  })));
  const reader = (await transport(target)(target.endpoint)).body.getReader();
  assert.equal(Buffer.from((await reader.read()).value).toString(), "partial reply");
  source.error(new Error("lost connection"));
  await assert.rejects(reader.read(), { code: "upstream_response_failed" });
  assert.equal(fetch.mock.callCount(), 1);
});

test("endpoint admission preserves exact origins and rejects endpoint decorations and resource bindings", () => {
  const target = selected("microsoft");
  const origins = new Set([new URL(target.endpoint).origin]);
  const admit = (endpoint, kind = "microsoft", resource = null) => admittedEndpoint({ ...target, endpoint, definition: { ...target.definition, kind, resource } }, origins, new Set(["127.0.0.1"]), "spotultra");
  assert.equal(admit(target.endpoint).href, target.endpoint);
  for (const endpoint of [target.endpoint + "?x=1", target.endpoint + "#fragment", target.endpoint.replace("https://", "https://user:pass@"), target.endpoint.replace("https:", "http:"), target.endpoint.replace(".invalid", ".invalid.evil")]) {
    assert.throws(() => admit(endpoint), { code: "upstream_endpoint_refused" });
  }
  assert.throws(() => admit(selected().endpoint, "spotultra", "fabric"), { code: "upstream_credential_binding_refused" });
});

test("request headers merge before policy filtering and private header injection", async (t) => {
  const target = selected();
  t.mock.method(globalThis, "fetch", async (request, init) => {
    assert.ok(request instanceof Request);
    assert.equal(init.headers.get("x-keep"), "request");
    assert.equal(init.headers.get("x-override"), "init");
    assert.equal(init.headers.get("x-private"), "instance");
    assert.equal(init.headers.get("authorization"), "Bearer fixture-token");
    assert.equal(init.headers.has("cookie"), false);
    assert.equal(init.headers.has("proxy-authorization"), false);
    return new Response(null, { status: 204 });
  });
  const request = new Request(target.endpoint, { headers: { "x-keep": "request", "x-override": "request", authorization: "caller", cookie: "secret" } });
  await transport(target, { authorize_private_request: async () => "fixture-token", private_headers: () => ({ "x-private": "instance" }) })(request, { headers: { "x-override": "init", "proxy-authorization": "secret" } });
});

test("request endpoint changes fail before authorization or dispatch", async (t) => {
  const target = selected();
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected dispatch"); });
  let authorized = false;
  await assert.rejects(transport(target, { authorize_private_request: async () => { authorized = true; return "token"; } })(target.endpoint + "/other"), { code: "upstream_endpoint_refused" });
  assert.equal(authorized, false);
  assert.equal(fetch.mock.callCount(), 0);
});

test("a response from another endpoint is cancelled before refusal even if cancellation fails", async (t) => {
  const target = selected("microsoft");
  let cancelled = 0;
  const response = new Response(new ReadableStream({ cancel() { cancelled += 1; throw new Error("cancel failed"); } }));
  Object.defineProperty(response, "url", { value: target.endpoint + "/other" });
  t.mock.method(globalThis, "fetch", async () => response);
  await assert.rejects(transport(target)(target.endpoint), { code: "upstream_endpoint_refused", message: "Fixture response_endpoint_refused" });
  assert.equal(cancelled, 1);
});

function watchResponseSignal(t, signal) {
  const listeners = new Set();
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  t.mock.method(signal, "addEventListener", (event, listener, options) => {
    if (event === "abort") {
      assert.equal(options.once, true);
      listeners.add(listener);
    }
    return add(event, listener, options);
  });
  t.mock.method(signal, "removeEventListener", (event, listener, options) => {
    if (event === "abort") listeners.delete(listener);
    return remove(event, listener, options);
  });
  return listeners;
}

test("stream completion strips framing headers, preserves metadata and removes the abort listener", async (t) => {
  const target = selected("microsoft");
  const original = new Response("reply", { status: 201, statusText: "Created fixture", headers: { "content-length": "5", "content-encoding": "gzip", "x-fixture": "kept" } });
  let listeners;
  t.mock.method(globalThis, "fetch", async (_request, init) => {
    listeners = watchResponseSignal(t, init.signal);
    return original;
  });
  const response = await transport(target)(target.endpoint);
  assert.equal(listeners.size, 1);
  assert.equal(response.status, 201);
  assert.equal(response.statusText, "Created fixture");
  assert.equal(response.headers.get("x-fixture"), "kept");
  assert.equal(response.headers.has("content-length"), false);
  assert.equal(response.headers.has("content-encoding"), false);
  assert.equal(await response.text(), "reply");
  assert.equal(original.body.locked, false);
  assert.equal(listeners.size, 0);
});

test("a bodyless response retains its identity and headers without a stream listener", async (t) => {
  const target = selected("microsoft");
  const original = new Response(null, { status: 204, headers: { "content-length": "0", "content-encoding": "gzip" } });
  let listeners;
  t.mock.method(globalThis, "fetch", async (_request, init) => {
    listeners = watchResponseSignal(t, init.signal);
    return original;
  });
  assert.equal(await transport(target)(target.endpoint), original);
  assert.equal(original.headers.get("content-encoding"), "gzip");
  assert.equal(listeners.size, 0);
});

test("caller abort cancels a pending body read once and removes the abort listener", async (t) => {
  const target = selected("microsoft");
  const caller = new AbortController();
  let cancellations = 0;
  let listeners;
  t.mock.method(globalThis, "fetch", async (_request, init) => {
    listeners = watchResponseSignal(t, init.signal);
    return new Response(new ReadableStream({ cancel() { cancellations += 1; throw new Error("cancel failed"); } }));
  });
  const reader = (await transport(target)(target.endpoint, { signal: caller.signal })).body.getReader();
  const rejected = assert.rejects(reader.read(), { code: "upstream_cancelled", message: "The upstream response was cancelled or exceeded its time limit." });
  caller.abort();
  await rejected;
  assert.equal(cancellations, 1);
  assert.equal(listeners.size, 0);
});

test("consumer cancellation swallows source cancellation failure and removes the abort listener", async (t) => {
  const target = selected("microsoft");
  let cancellations = 0;
  let listeners;
  t.mock.method(globalThis, "fetch", async (_request, init) => {
    listeners = watchResponseSignal(t, init.signal);
    return new Response(new ReadableStream({ cancel() { cancellations += 1; throw new Error("cancel failed"); } }));
  });
  const response = await transport(target)(target.endpoint);
  await response.body.cancel("consumer reason");
  assert.equal(cancellations, 1);
  assert.equal(listeners.size, 0);
});

test("read failure removes the abort listener and exposes only the configured error", async (t) => {
  const target = selected("microsoft");
  let source;
  let listeners;
  t.mock.method(globalThis, "fetch", async (_request, init) => {
    listeners = watchResponseSignal(t, init.signal);
    return new Response(new ReadableStream({ start(controller) { source = controller; } }));
  });
  const response = await transport(target)(target.endpoint);
  source.error(new Error("secret read failure"));
  await assert.rejects(response.text(), { code: "upstream_response_failed", message: "The upstream HTTP response could not be read completely." });
  assert.equal(listeners.size, 0);
});
