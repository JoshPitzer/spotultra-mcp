import { GatewayError, type CredentialProvider, type ResolvedUpstream, type UpstreamLimits } from "@spotultra/gateway-core";
import { abortable } from "../../lifecycle/abort.js";

export type PrivateRequestAuthorizer = (target: ResolvedUpstream, signal: AbortSignal) => Promise<string>;

export function admittedEndpoint(target: ResolvedUpstream, allowedOrigins: ReadonlySet<string>, allowedLoopbackHosts: ReadonlySet<string>): URL {
  const endpoint = new URL(target.endpoint);
  if (endpoint.username !== "" || endpoint.password !== "" || endpoint.hash !== "" || endpoint.search !== "") {
    throw new GatewayError("upstream_endpoint_refused", "An upstream endpoint must not contain credentials, a query, or a fragment.");
  }
  if (target.definition.kind === "spotultra" && target.definition.resource !== null) {
    throw new GatewayError("upstream_credential_binding_refused", "Microsoft access tokens must not be forwarded to a private authored-server endpoint. Dedicated local identity must be configured before authenticated private hosting is enabled.");
  }
  const local = target.definition.kind === "spotultra" && endpoint.protocol === "http:" && allowedLoopbackHosts.has(endpoint.hostname);
  const microsoft = target.definition.kind === "microsoft" && endpoint.protocol === "https:" && allowedOrigins.has(endpoint.origin);
  if (!local && !microsoft) {
    throw new GatewayError("upstream_endpoint_refused", "The upstream endpoint is outside the permitted origin and transport policy.");
  }
  return endpoint;
}

function requestDeadline(timeoutMs: number, ...signals: (AbortSignal | undefined)[]): { signal: AbortSignal; clear: () => void } {
  const timeout = new AbortController();
  const timer = setTimeout(() => {
    timeout.abort(new GatewayError("upstream_cancelled", "The upstream request exceeded its configured time limit."));
  }, timeoutMs);
  timer.unref();
  return {
    signal: AbortSignal.any([timeout.signal, ...signals.filter((signal): signal is AbortSignal => signal !== undefined)]),
    clear: () => clearTimeout(timer),
  };
}

function boundedBody(response: Response, limit: number, signal: AbortSignal, cleanup: () => void): Response {
  if (response.body === null) {
    cleanup();
    return response;
  }
  const length = response.headers.get("content-length");
  if (length !== null && /^\d+$/u.test(length) && Number(length) > limit) {
    cleanup();
    void response.body.cancel().catch(() => undefined);
    throw new GatewayError("upstream_response_too_large", "The upstream HTTP response exceeded its configured byte limit.");
  }
  const reader = response.body.getReader();
  let bytes = 0;
  let closed = false;
  let onAbort: (() => void) | undefined;
  const finish = (): void => {
    closed = true;
    cleanup();
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      onAbort = () => {
        if (closed) return;
        finish();
        void reader.cancel().catch(() => undefined);
        controller.error(new GatewayError("upstream_cancelled", "The upstream response was cancelled or exceeded its time limit."));
      };
      signal.addEventListener("abort", onAbort, { once: true });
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
          controller.error(new GatewayError("upstream_response_too_large", "The upstream HTTP response exceeded its configured byte limit."));
          return;
        }
        controller.enqueue(next.value);
      } catch {
        if (!closed) {
          finish();
          controller.error(new GatewayError("upstream_response_failed", "The upstream HTTP response could not be read completely."));
        }
      }
    },
    async cancel() {
      finish();
      await reader.cancel().catch(() => undefined);
    },
  });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

export function createUpstreamFetch(input: {
  readonly target: ResolvedUpstream;
  readonly endpoint: URL;
  readonly credentials: CredentialProvider;
  readonly authorize_private_request?: PrivateRequestAuthorizer;
  readonly limits: UpstreamLimits;
  readonly lifetime: AbortSignal;
}): typeof fetch {
  return async (request, init) => {
    const requestUrl = request instanceof Request ? new URL(request.url) : new URL(String(request));
    if (requestUrl.href !== input.endpoint.href) {
      throw new GatewayError("upstream_endpoint_refused", "The MCP transport attempted to leave its configured endpoint.");
    }
    const deadline = requestDeadline(input.limits.request_timeout_ms, input.lifetime, init?.signal ?? undefined, request instanceof Request ? request.signal : undefined);
    const signal = deadline.signal;
    try {
      const headers = new Headers(request instanceof Request ? request.headers : undefined);
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
      headers.delete("authorization");
      headers.delete("proxy-authorization");
      headers.delete("cookie");
      if (input.target.definition.kind === "spotultra") {
        if (input.target.definition.resource !== null) {
          throw new GatewayError("upstream_credential_binding_refused", "Microsoft access tokens must not be forwarded to a private authored-server endpoint.");
        }
        if (input.authorize_private_request === undefined) {
          throw new GatewayError("upstream_private_auth_required", "Private authored-server authentication has not been configured.");
        }
        let token: string;
        try {
          token = await abortable(input.authorize_private_request(input.target, signal), signal);
        } catch (error) {
          if (error instanceof GatewayError) throw error;
          if (signal.aborted) throw new GatewayError("upstream_cancelled", "The private upstream request was cancelled or exceeded its time limit.");
          throw new GatewayError("upstream_private_auth_unavailable", "Private authored-server authentication could not be established.");
        }
        if (typeof token !== "string" || token.length === 0 || token.length > 4096 || !/^[A-Za-z0-9._~+\/-]+=*$/u.test(token)) {
          throw new GatewayError("upstream_private_auth_invalid", "Private authored-server authentication returned an invalid credential.");
        }
        headers.set("authorization", `Bearer ${token}`);
      } else if (input.target.definition.resource !== null) {
        const token = await abortable(input.credentials.acquire(input.target.definition.resource, signal), signal);
        headers.set("authorization", `Bearer ${token}`);
      }
      signal.throwIfAborted();
      const response = await abortable(fetch(request, { ...init, headers, signal, redirect: "error", credentials: "omit" }), signal);
      if (response.url !== "" && new URL(response.url).href !== input.endpoint.href) {
        await response.body?.cancel().catch(() => undefined);
        throw new GatewayError("upstream_endpoint_refused", "The upstream response came from another endpoint.");
      }
      signal.throwIfAborted();
      const method = (init?.method ?? (request instanceof Request ? request.method : "GET")).toUpperCase();
      const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (method === "GET" && response.ok && contentType === "text/event-stream") deadline.clear();
      return boundedBody(response, input.limits.response_max_bytes, signal, deadline.clear);
    } catch (error) {
      deadline.clear();
      throw error;
    }
  };
}
