import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createMcpHandler, type McpServer } from "@modelcontextprotocol/server";
import { GatewayError } from "@spotultra/gateway-core";
import type { RuntimeSettings } from "../configuration/types.js";

export interface PrivateServerHandle {
  readonly endpoint: string;
  close(): Promise<void>;
}

function sameCredential(value: string | undefined, expected: string): boolean {
  if (value === undefined || value.length !== expected.length) return false;
  const supplied = Buffer.from(value);
  const required = Buffer.from(expected);
  return supplied.byteLength === required.byteLength && timingSafeEqual(supplied, required);
}

function headerCount(request: IncomingMessage, name: string): number {
  let count = 0;
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index]?.toLowerCase() === name) count += 1;
  }
  return count;
}

function refuse(response: ServerResponse, status: number): void {
  if (response.destroyed || response.headersSent) return;
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", connection: "close" });
  response.end(JSON.stringify({ error: status === 403 ? "private_access_denied" : "private_request_refused" }));
}

async function limited<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    throw new GatewayError("private_request_cancelled", "The private request was cancelled.");
  }
  let abort: (() => void) | undefined;
  const cancellation = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new GatewayError("private_request_cancelled", "The private request was cancelled."));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([promise, cancellation]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

export async function hostPrivateServer(input: {
  readonly createServer: () => McpServer;
  readonly credential: string;
  readonly settings: RuntimeSettings["authored_host"];
}): Promise<PrivateServerHandle> {
  const settings = input.settings;
  if (settings.hostname !== "127.0.0.1" || !/^\/[a-z][a-z0-9/-]*$/u.test(settings.path)) {
    throw new GatewayError("private_host_invalid", "Private hosting requires an admitted loopback endpoint.");
  }
  const lifetime = new AbortController();
  const handler = createMcpHandler(input.createServer, { legacy: "stateless", responseMode: "json", maxSubscriptions: 0, keepAliveMs: 0 });
  let endpoint = "";
  const server = createServer((request, response) => {
    const requestLifetime = new AbortController();
    const timer = setTimeout(() => requestLifetime.abort(), settings.request_timeout_ms);
    timer.unref();
    const signal = AbortSignal.any([lifetime.signal, requestLifetime.signal]);
    const disconnected = (): void => { if (!response.writableEnded) requestLifetime.abort(); };
    response.once("close", disconnected);
    const abortRequest = (): void => { if (!request.complete) request.destroy(); };
    signal.addEventListener("abort", abortRequest, { once: true });
    void (async () => {
      const url = new URL(endpoint);
      if (request.headers.host !== url.host || headerCount(request, "host") !== 1 || request.url !== settings.path
        || request.headers.origin !== undefined || headerCount(request, "authorization") !== 1
        || !sameCredential(request.headers.authorization, `Bearer ${input.credential}`)) {
        refuse(response, 403);
        return;
      }
      if (request.method !== "POST") {
        response.setHeader("allow", "POST");
        refuse(response, 405);
        return;
      }
      const declaredLength = request.headers["content-length"];
      if (declaredLength !== undefined && (!/^\d+$/u.test(declaredLength) || Number(declaredLength) > settings.request_max_bytes)) {
        refuse(response, 413);
        return;
      }
      const chunks: Buffer[] = [];
      let length = 0;
      const iterator = request[Symbol.asyncIterator]();
      while (true) {
        const chunk = await limited(iterator.next(), signal);
        if (chunk.done) break;
        const bytes = Buffer.isBuffer(chunk.value) ? chunk.value : Buffer.from(chunk.value);
        length += bytes.byteLength;
        if (length > settings.request_max_bytes) {
          refuse(response, 413);
          return;
        }
        chunks.push(bytes);
      }
      const body = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      }
      headers.delete("authorization");
      headers.delete("cookie");
      const webRequest = new Request(endpoint, { method: "POST", headers, body, signal });
      const result = await limited(handler.fetch(webRequest), signal);
      const output: Uint8Array[] = [];
      let outputBytes = 0;
      if (result.body !== null) {
        const reader = result.body.getReader();
        try {
          while (true) {
            const next = await limited(reader.read(), signal);
            if (next.done) break;
            outputBytes += next.value.byteLength;
            if (outputBytes > settings.response_max_bytes) {
              await reader.cancel();
              throw new GatewayError("private_result_too_large", "The private server response exceeded its byte limit.");
            }
            output.push(next.value);
          }
        } finally {
          reader.releaseLock();
        }
      }
      if (signal.aborted) throw new GatewayError("private_request_cancelled", "The private request was cancelled.");
      response.writeHead(result.status, { ...Object.fromEntries(result.headers), "cache-control": "no-store" });
      response.end(Buffer.concat(output));
    })().catch(() => refuse(response, signal.aborted ? 408 : 400)).finally(() => {
      clearTimeout(timer);
      response.removeListener("close", disconnected);
      signal.removeEventListener("abort", abortRequest);
    });
  });
  server.requestTimeout = settings.request_timeout_ms;
  server.headersTimeout = settings.request_timeout_ms;
  try {
    const listening = once(server, "listening");
    server.listen(0, settings.hostname);
    await listening;
    const address = server.address();
    if (address === null || typeof address === "string") throw new GatewayError("private_host_unavailable", "The private server did not bind a loopback endpoint.");
    endpoint = `http://${settings.hostname}:${address.port}${settings.path}`;
  } catch (error) {
    lifetime.abort();
    await handler.close();
    server.close();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    endpoint,
    close() {
      closing ??= (async () => {
        lifetime.abort();
        const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.all([stopped, handler.close()]),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(new GatewayError("private_shutdown_timeout", "The private server did not close within its time limit.")), settings.shutdown_timeout_ms);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      })();
      return closing;
    },
  };
}
