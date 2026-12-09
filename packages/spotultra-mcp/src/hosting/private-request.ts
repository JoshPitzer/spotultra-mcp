import { timingSafeEqual } from "node:crypto";
import { Writable } from "node:stream";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { contractsConfig, GatewayError } from "@spotultra/gateway-core";
import { configurationConfig } from "../configuration/config.js";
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

export interface HostWire {
  readonly admitted_hosts: readonly string[];
  readonly endpoint: string;
  readonly authorization_header: string;
  readonly authorization_prefix: string;
}

export function createPrivateRequestHandler(input: {
  readonly credential: string;
  readonly ready?: (signal: AbortSignal) => Promise<void>;
  readonly call?: <T>(id: string | undefined, run: () => Promise<T>) => Promise<T>;
}, host: {
  readonly signal: AbortSignal;
  readonly endpoint: () => string;
  readonly settings: RuntimeSettings["authored_host"];
  readonly wire: HostWire;
  readonly fetch: (request: Request, options: { parsedBody: unknown }) => Promise<Response>;
}): RequestListener {
  const settings = host.settings;
  const wire = host.wire;
  return (request, response) => {
    const requestLifetime = new AbortController();
    const signal = AbortSignal.any([host.signal, requestLifetime.signal]);
    const disconnected = (): void => { if (!response.writableEnded) requestLifetime.abort(); };
    response.once(http.events.close, disconnected);
    const abortRequest = (): void => { if (!request.complete) request.destroy(); };
    signal.addEventListener(abortEvent, abortRequest, { once: true });
    void (async () => {
      const url = new URL(host.endpoint());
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
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(http.value_separator) : value);
      }
      headers.delete(wire.authorization_header);
      headers.delete(http.headers.cookie);
      const call = request.headers[http.headers.call];
      headers.delete(http.headers.call);
      if (headerCount(request, http.headers.call) > 1) {
        refuse(response, statuses.bad_request, refusals.refused);
        return;
      }
      const webRequest = new Request(host.endpoint(), { method: http.method, headers, body, signal });
      const fetched = (): Promise<Response> => host.fetch(webRequest, { parsedBody });
      let result: Response;
      try { result = await limited(input.call === undefined ? fetched() : input.call(typeof call === "string" ? call : undefined, fetched), signal); }
      catch (error) {
        if (!(error instanceof GatewayError) || signal.aborted) throw error;
        refuse(response, statuses.unavailable, refusalOf(error));
        return;
      }
      if (signal.aborted) throw failure(errors.cancelled);
      response.writeHead(result.status, { ...Object.fromEntries(result.headers), [http.headers.cache_control]: http.values.no_store });
      if (result.body === null) response.end();
      else await result.body.pipeTo(Writable.toWeb(response), { signal });
    })().catch(() => {
      if (response.headersSent) response.destroy();
      else if (signal.aborted) refuse(response, statuses.timeout, refusals.cancelled);
      else refuse(response, statuses.bad_request, refusals.refused);
    }).finally(() => {
      response.removeListener(http.events.close, disconnected);
      signal.removeEventListener(abortEvent, abortRequest);
    });
  };
}
