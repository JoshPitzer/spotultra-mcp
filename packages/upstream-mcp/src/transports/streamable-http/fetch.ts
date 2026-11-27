import { AsyncLocalStorage } from "node:async_hooks";
import { contractsConfig, GatewayError, type CredentialProvider, type ResolvedUpstream, type UpstreamLimits } from "@spotultra/gateway-core";
import type { Agent } from "undici";
import { abortable } from "../../lifecycle/abort.js";
import { lifecycleConfig } from "../../lifecycle/config.js";
import { streamableHttpConfig } from "./config.js";

const { codes, messages } = streamableHttpConfig.errors;
const { kinds, protocols, headers: headerNames, patterns } = streamableHttpConfig.http;
const cancelled = lifecycleConfig.errors.codes.cancelled;
const CONTENT_LENGTH = new RegExp(patterns.content_length.source, patterns.content_length.flags);
const abortEvent = contractsConfig.platform.events.abort;

const callSignals = new AsyncLocalStorage<AbortSignal>();

export function withCallSignal<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  return callSignals.run(signal, run);
}

export type PrivateRequestAuthorizer = (target: ResolvedUpstream, signal: AbortSignal) => Promise<string>;

interface TransportError {
  readonly code: string;
  readonly message: string;
}

export interface UpstreamTransportSettings {
  readonly no_time_limit: number;
  readonly private_kind: string;
  readonly authorization_header: string;
  readonly removed_headers: readonly string[];
  readonly authorization_prefix: string;
  readonly private_token: { readonly max_chars: number; readonly pattern: string; readonly flags: string };
  readonly request: { readonly redirect: RequestRedirect; readonly credentials: RequestCredentials };
  readonly errors: Readonly<Record<"credential_binding_refused" | "private_auth_required" | "private_cancelled" | "private_auth_unavailable" | "private_auth_invalid" | "response_endpoint_refused", TransportError>>;
}

function transportError(error: TransportError): GatewayError {
  return new GatewayError(error.code, error.message);
}

export function admittedEndpoint(target: ResolvedUpstream, allowedOrigins: ReadonlySet<string>, allowedLoopbackHosts: ReadonlySet<string>, privateKind: string): URL {
  const endpoint = new URL(target.endpoint);
  if (endpoint.username !== "" || endpoint.password !== "" || endpoint.hash !== "" || endpoint.search !== "") {
    throw new GatewayError(codes.endpoint_refused, messages.endpoint_parts);
  }
  if (target.definition.kind === privateKind && target.definition.resource !== null) {
    throw new GatewayError(codes.credential_binding_refused, messages.credential_binding_refused);
  }
  const local = target.definition.kind === privateKind && endpoint.protocol === protocols.private && allowedLoopbackHosts.has(endpoint.hostname);
  const microsoft = target.definition.kind === kinds.microsoft && endpoint.protocol === protocols.microsoft && allowedOrigins.has(endpoint.origin);
  if (!local && !microsoft) {
    throw new GatewayError(codes.endpoint_refused, messages.endpoint_outside_policy);
  }
  return endpoint;
}

function requestSignal(...signals: (AbortSignal | undefined)[]): AbortSignal {
  return AbortSignal.any(signals.filter((signal): signal is AbortSignal => signal !== undefined));
}

function boundedBody(response: Response, limit: number, signal: AbortSignal): Response {
  if (response.body === null) {
    return response;
  }
  const length = response.headers.get(headerNames.content_length);
  if (length !== null && CONTENT_LENGTH.test(length) && Number(length) > limit) {
    void response.body.cancel().catch(() => undefined);
    throw new GatewayError(codes.response_too_large, messages.response_too_large);
  }
  const reader = response.body.getReader();
  let bytes = 0;
  let closed = false;
  let onAbort: (() => void) | undefined;
  const finish = (): void => {
    closed = true;
    if (onAbort !== undefined) signal.removeEventListener(abortEvent, onAbort);
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      onAbort = () => {
        if (closed) return;
        finish();
        void reader.cancel().catch(() => undefined);
        controller.error(new GatewayError(cancelled, messages.response_cancelled));
      };
      signal.addEventListener(abortEvent, onAbort, { once: true });
      if (signal.aborted) onAbort();
    },
    async pull(controller) {
      if (closed) return;
      try {
        const next = await reader.read();
        if (closed) return;
        if (next.done) {
          finish();
          reader.releaseLock();
          controller.close();
          return;
        }
        bytes += next.value.byteLength;
        if (bytes > limit) {
          finish();
          await reader.cancel().catch(() => undefined);
          controller.error(new GatewayError(codes.response_too_large, messages.response_too_large));
          return;
        }
        controller.enqueue(next.value);
      } catch {
        if (!closed) {
          finish();
          controller.error(new GatewayError(codes.response_failed, messages.response_failed));
        }
      }
    },
    async cancel() {
      finish();
      await reader.cancel().catch(() => undefined);
    },
  });
  const headers = new Headers(response.headers);
  headers.delete(headerNames.content_length);
  headers.delete(headerNames.content_encoding);
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

export function createUpstreamFetch(input: {
  readonly target: ResolvedUpstream;
  readonly endpoint: URL;
  readonly credentials: CredentialProvider;
  readonly authorize_private_request?: PrivateRequestAuthorizer;
  readonly private_headers?: () => Readonly<Record<string, string>>;
  readonly limits: UpstreamLimits;
  readonly transport: UpstreamTransportSettings;
  readonly dispatcher: Agent;
  readonly lifetime: AbortSignal;
}): typeof fetch {
  const dispatcher = input.dispatcher;
  const settings = input.transport;
  const errors = settings.errors;
  const tokenPattern = new RegExp(settings.private_token.pattern, settings.private_token.flags);
  return async (request, init) => {
    const requestUrl = request instanceof Request ? new URL(request.url) : new URL(String(request));
    if (requestUrl.href !== input.endpoint.href) {
      throw new GatewayError(codes.endpoint_refused, messages.endpoint_left);
    }
    const signal = requestSignal(input.lifetime, init?.signal ?? undefined, request instanceof Request ? request.signal : undefined, callSignals.getStore());
    const headers = new Headers(request instanceof Request ? request.headers : undefined);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    headers.delete(settings.authorization_header);
    for (const name of settings.removed_headers) headers.delete(name);
    if (input.target.definition.kind === settings.private_kind) {
      if (input.target.definition.resource !== null) {
        throw transportError(errors.credential_binding_refused);
      }
      if (input.authorize_private_request === undefined) {
        throw transportError(errors.private_auth_required);
      }
      let token: string;
      try {
        token = await abortable(input.authorize_private_request(input.target, signal), signal);
      } catch (error) {
        if (error instanceof GatewayError) throw error;
        if (signal.aborted) throw transportError(errors.private_cancelled);
        throw transportError(errors.private_auth_unavailable);
      }
      if (typeof token !== "string" || token.length === 0 || token.length > settings.private_token.max_chars || !tokenPattern.test(token)) {
        throw transportError(errors.private_auth_invalid);
      }
      headers.set(settings.authorization_header, settings.authorization_prefix + token);
      for (const [name, value] of Object.entries(input.private_headers?.() ?? {})) headers.set(name, value);
    } else if (input.target.definition.resource !== null) {
      const token = await abortable(input.credentials.acquire(input.target.definition.resource, signal), signal);
      headers.set(settings.authorization_header, settings.authorization_prefix + token);
    }
    signal.throwIfAborted();
    const response = await abortable(fetch(request, { ...init, headers, signal, redirect: settings.request.redirect, credentials: settings.request.credentials, dispatcher } as RequestInit), signal);
    if (response.url !== "" && new URL(response.url).href !== input.endpoint.href) {
      await response.body?.cancel().catch(() => undefined);
      throw transportError(errors.response_endpoint_refused);
    }
    signal.throwIfAborted();
    return boundedBody(response, input.limits.response_max_bytes, signal);
  };
}
