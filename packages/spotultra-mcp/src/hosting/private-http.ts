import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createMcpHandler, type McpServer } from "@modelcontextprotocol/server";
import { contractsConfig, GatewayError, isObject } from "@spotultra/gateway-core";
import { configurationConfig } from "../configuration/config.js";
import { fill } from "../configuration/text.js";
import type { RuntimeSettings } from "../configuration/types.js";
import { hostingConfig } from "./config.js";

const { errors, http } = hostingConfig;
const refusals = errors.refusals;
const statuses = http.statuses;
const abortEvent = contractsConfig.platform.events.abort;

interface Refusal {
  readonly code: string;
  readonly message: string;
}

function failure(error: Refusal): GatewayError {
  return new GatewayError(error.code, error.message);
}

export type HostSettings = Omit<RuntimeSettings["authored_host"], "response_max_bytes"> & Partial<Pick<RuntimeSettings["authored_host"], "response_max_bytes">>;

export interface HostWire {
  readonly admitted_hosts: readonly string[];
  readonly endpoint: string;
  readonly authorization_header: string;
  readonly authorization_prefix: string;
}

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
  for (let index = 0; index < request.rawHeaders.length; index += http.raw_header_step) {
    if (request.rawHeaders[index]?.toLowerCase() === name) count += 1;
  }
  return count;
}

function refuse(response: ServerResponse, status: number, refusal: Refusal): void {
  if (response.destroyed || response.headersSent) return;
  response.writeHead(status, { [http.headers.content_type]: http.values.json, [http.headers.cache_control]: http.values.no_store, [http.headers.connection]: http.values.close });
  response.end(JSON.stringify({ error: { code: refusal.code, message: refusal.message } }));
}

function refusalOf(error: unknown): Refusal {
  return error instanceof GatewayError ? { code: error.code, message: error.message } : refusals.unavailable;
}

async function limited<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    throw failure(errors.cancelled);
  }
  let abort: (() => void) | undefined;
  const cancellation = new Promise<never>((_resolve, reject) => {
    abort = () => reject(failure(errors.cancelled));
    signal.addEventListener(abortEvent, abort, { once: true });
  });
  try {
    return await Promise.race([promise, cancellation]);
  } finally {
    if (abort) signal.removeEventListener(abortEvent, abort);
  }
}

export async function hostPrivateServer(input: {
  readonly createServer: () => McpServer;
  readonly credential: string;
  readonly settings: HostSettings;
  readonly wire: HostWire;
  readonly ready?: (signal: AbortSignal) => Promise<void>;
}): Promise<PrivateServerHandle> {
  const settings = input.settings;
  const wire = input.wire;
  if (!wire.admitted_hosts.includes(settings.hostname)) {
    throw failure(errors.host_invalid);
  }
  const lifetime = new AbortController();
  const handler = createMcpHandler(input.createServer, { legacy: http.handler.legacy as "stateless", responseMode: http.handler.responseMode as "json", maxSubscriptions: 0, keepAliveMs: 0 });
  let endpoint = "";
  const inFlight = new Map<unknown, Set<AbortController>>();
  const server = createServer((request, response) => {
    const requestLifetime = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, requestLifetime.signal]);
    const disconnected = (): void => { if (!response.writableEnded) requestLifetime.abort(); };
    response.once(http.events.close, disconnected);
    const abortRequest = (): void => { if (!request.complete) request.destroy(); };
    signal.addEventListener(abortEvent, abortRequest, { once: true });
    void (async () => {
      const url = new URL(endpoint);
      const supplied = request.headers[wire.authorization_header];
      if (request.headers.host !== url.host || headerCount(request, http.headers.host) !== 1 || request.url !== settings.path
        || request.headers.origin !== undefined || headerCount(request, wire.authorization_header) !== 1
        || !sameCredential(typeof supplied === "string" ? supplied : undefined, wire.authorization_prefix + input.credential)) {
        refuse(response, statuses.denied, refusals.denied);
        return;
      }
      if (request.method !== http.method) {
        response.setHeader(http.headers.allow, http.method);
        refuse(response, statuses.method_not_allowed, refusals.method_not_allowed);
        return;
      }
      const chunks: Buffer[] = [];
      const iterator = request[Symbol.asyncIterator]();
      while (true) {
        const chunk = await limited(iterator.next(), signal);
        if (chunk.done) break;
        chunks.push(Buffer.isBuffer(chunk.value) ? chunk.value : Buffer.from(chunk.value));
      }
      if (input.ready !== undefined) {
        try { await limited(input.ready(signal), signal); }
        catch (error) {
          refuse(response, statuses.unavailable, refusalOf(error));
          return;
        }
      }
      const body = new TextDecoder(configurationConfig.files.decoder_label, { fatal: true }).decode(Buffer.concat(chunks));
      let parsedBody: unknown;
      try { parsedBody = JSON.parse(body); }
      catch {
        refuse(response, statuses.bad_request, refusals.refused);
        return;
      }
      const message = isObject(parsedBody) ? parsedBody : undefined;
      if (message?.method === http.cancellation.method) {
        const params = message.params;
        for (const controller of inFlight.get(isObject(params) ? params[http.cancellation.request_id] : undefined) ?? []) controller.abort();
      } else if (typeof message?.id === "string" || typeof message?.id === "number") {
        const held = inFlight.get(message.id) ?? new Set<AbortController>();
        held.add(requestLifetime);
        inFlight.set(message.id, held);
        response.once(http.events.close, () => {
          held.delete(requestLifetime);
          if (held.size === 0 && inFlight.get(message.id) === held) inFlight.delete(message.id);
        });
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(http.value_separator) : value);
      }
      headers.delete(wire.authorization_header);
      headers.delete(http.headers.cookie);
      const webRequest = new Request(endpoint, { method: http.method, headers, body, signal });
      const result = await limited(handler.fetch(webRequest, { parsedBody }), signal);
      const output: Uint8Array[] = [];
      let outputBytes = 0;
      if (result.body !== null) {
        const reader = result.body.getReader();
        try {
          while (true) {
            const next = await limited(reader.read(), signal);
            if (next.done) break;
            outputBytes += next.value.byteLength;
            if (settings.response_max_bytes !== undefined && outputBytes > settings.response_max_bytes) {
              await reader.cancel();
              refuse(response, statuses.result_too_large, refusals.result_too_large);
              return;
            }
            output.push(next.value);
          }
        } finally {
          reader.releaseLock();
        }
      }
      if (signal.aborted) throw failure(errors.cancelled);
      response.writeHead(result.status, { ...Object.fromEntries(result.headers), [http.headers.cache_control]: http.values.no_store });
      response.end(Buffer.concat(output));
    })().catch(() => {
      if (signal.aborted) refuse(response, statuses.timeout, refusals.cancelled);
      else refuse(response, statuses.bad_request, refusals.refused);
    }).finally(() => {
      response.removeListener(http.events.close, disconnected);
      signal.removeEventListener(abortEvent, abortRequest);
    });
  });
  server.requestTimeout = settings.no_time_limit;
  server.headersTimeout = settings.no_time_limit;
  try {
    const listening = once(server, http.events.listening);
    server.listen(0, settings.hostname);
    await listening;
    const address = server.address();
    if (address === null || typeof address === "string") throw failure(errors.host_unavailable);
    endpoint = fill(wire.endpoint, { hostname: settings.hostname, port: String(address.port), path: settings.path });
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
              timer = setTimeout(() => reject(failure(errors.shutdown_timeout)), settings.shutdown_timeout_ms);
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
