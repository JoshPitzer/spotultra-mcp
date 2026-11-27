import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import { createUpstreamProvider } from "@spotultra/upstream-mcp";

export const runtime = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));

export const tool = {
  name: "fixture_echo",
  description: "Local regression fixture",
  inputSchema: { type: "object", properties: { value: { type: "string" } }, additionalProperties: false },
};

export function target(endpoint, overrides = {}) {
  return {
    definition: {
      id: "fixture",
      kind: "spotultra",
      name: "Local fixture",
      description: "Local regression fixture",
      endpoint,
      resource: null,
      context: [],
      keywords: [],
      requirements: [],
      ...overrides,
    },
    endpoint,
    connection_key: endpoint,
  };
}

export function provider(overrides = {}) {
  const { limits = {}, ...rest } = overrides;
  return createUpstreamProvider({
    identity: { name: "spotultra-upstream-regressions", version: "0.0.0" },
    credentials: { acquire: async () => { throw new Error("Unexpected fixture credential request"); } },
    limits: {
      ...runtime.upstream_limits,
      connect_timeout_ms: 1500,
      idle_timeout_ms: 5000,
      ...limits,
    },
    transport: runtime.upstream_transport,
    allowed_origins: [],
    allowed_loopback_hosts: runtime.endpoint_policy.private_hosts,
    authorize_private_request: async () => "synthetic-private-transport-credential",
    ...rest,
  });
}

export async function localServer(t, handle) {
  const sockets = new Set();
  const lifetime = new AbortController();
  const failures = [];
  const server = createServer((request, response) => {
    void Promise.resolve(handle(request, response, lifetime.signal)).catch((error) => {
      if (!lifetime.signal.aborted) failures.push(error);
      if (!response.destroyed) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ fixtureError: error.message }));
      }
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  const endpoint = `http://127.0.0.1:${server.address().port}/mcp`;
  let closing;
  const close = () => {
    closing ??= (async () => {
      lifetime.abort();
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      for (const socket of sockets) socket.destroy();
      await closed;
      if (failures.length > 0) throw new AggregateError(failures, "Local HTTP fixture failed");
    })();
    return closing;
  };
  t.after(close);
  return { endpoint, close, sockets };
}

export async function jsonBody(request) {
  const parts = [];
  for await (const part of request) parts.push(part);
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

export function jsonResponse(response, id, result, headers = {}) {
  response.writeHead(200, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
}

export function rpcFailure(response, id, code, message, data) {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } }));
}

export async function legacyFixture(t, options = {}) {
  const state = { requests: [], initializations: 0, calls: 0, lists: 0, sseOpened: 0, sseClosed: 0, session: "fixture-session-1" };
  const local = await localServer(t, async (request, response, signal) => {
    if (request.method === "GET") {
      if (!options.sse) {
        response.writeHead(405);
        response.end();
        return;
      }
      state.sseOpened += 1;
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      response.write(": fixture-open\n\n");
      const heartbeat = setInterval(() => response.write(": fixture-heartbeat\n\n"), 20);
      response.once("close", () => {
        clearInterval(heartbeat);
        state.sseClosed += 1;
      });
      return;
    }
    if (request.method === "DELETE") {
      response.writeHead(204);
      response.end();
      return;
    }
    const message = await jsonBody(request);
    state.requests.push({ method: message.method, params: message.params, session: request.headers["mcp-session-id"] });
    if (message.method === "server/discover") {
      rpcFailure(response, message.id, -32601, "Legacy-only local fixture");
      return;
    }
    if (message.method === "initialize") {
      state.initializations += 1;
      jsonResponse(response, message.id, {
        protocolVersion: "2025-11-25",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "local-legacy-fixture", version: "0.0.0" },
      }, { "mcp-session-id": state.session });
      return;
    }
    if (message.id === undefined) {
      response.writeHead(202);
      response.end();
      return;
    }
    if (message.method === "tools/list") {
      state.lists += 1;
      const result = options.list ? await options.list(message, state, signal) : { tools: [options.tool ?? tool] };
      if (!response.destroyed) jsonResponse(response, message.id, result);
      return;
    }
    if (message.method === "tools/call") {
      state.calls += 1;
      const result = options.call ? await options.call(message, state, signal) : { content: [{ type: "text", text: message.params.arguments?.value ?? "ok" }] };
      if (!response.destroyed) {
        if (result.rpcError) rpcFailure(response, message.id, result.rpcError.code, result.rpcError.message, result.rpcError.data);
        else jsonResponse(response, message.id, result);
      }
      return;
    }
    rpcFailure(response, message.id, -32601, "Unknown fixture method");
  });
  return { ...local, state, target: target(local.endpoint) };
}

export async function sdkFixture(t) {
  const state = { methods: [], calls: 0 };
  const handler = createMcpHandler(() => {
    const server = new Server({ name: "local-sdk-fixture", version: "0.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler("tools/list", () => ({ tools: [tool] }));
    server.setRequestHandler("tools/call", async (request) => {
      state.calls += 1;
      return { content: [{ type: "text", text: request.params.arguments?.value ?? "ok" }] };
    });
    return server;
  }, { keepAliveMs: 0 });
  t.after(() => handler.close());
  const local = await localServer(t, async (request, response, signal) => {
    const body = request.method === "POST" ? await jsonBody(request) : undefined;
    if (body) state.methods.push(body.method);
    const webRequest = new Request(`http://${request.headers.host}${request.url}`, {
      method: request.method,
      headers: request.headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal,
    });
    const result = await handler.fetch(webRequest);
    response.writeHead(result.status, Object.fromEntries(result.headers));
    if (result.body !== null) {
      for await (const chunk of result.body) response.write(chunk);
    }
    response.end();
  });
  return { ...local, state, target: target(local.endpoint) };
}

export async function waitFor(predicate, message, timeout = 1000) {
  const until = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() >= until) throw new Error(message);
    await delay(5);
  }
}

export { delay };
