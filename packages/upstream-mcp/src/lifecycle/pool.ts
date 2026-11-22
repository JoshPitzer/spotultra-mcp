import { Agent } from "undici";
import { Client, ProtocolError, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { GatewayError, type CredentialProvider, type ResolvedUpstream, type UpstreamLimits } from "@spotultra/gateway-core";
import { admittedEndpoint, createUpstreamFetch, type PrivateRequestAuthorizer, type UpstreamTransportSettings } from "../transports/streamable-http/fetch.js";
import { abortable, deadlineSignal, upstreamError } from "./abort.js";

export interface UpstreamProviderInput {
  readonly identity: { readonly name: string; readonly version: string };
  readonly credentials: CredentialProvider;
  readonly authorize_private_request?: PrivateRequestAuthorizer;
  readonly limits: UpstreamLimits;
  readonly transport: UpstreamTransportSettings;
  readonly allowed_origins: readonly string[];
  readonly allowed_loopback_hosts: readonly string[];
}

interface Connection {
  readonly key: string;
  readonly signature: string;
  readonly client: Client;
  readonly lifetime: AbortController;
  ready: Promise<void>;
  connected: boolean;
  active: number;
  last_used: number;
  closed: boolean;
  unhealthy: boolean;
  failure?: GatewayError;
  transport_error?: GatewayError;
  disposal?: Promise<void>;
  idle_timer?: ReturnType<typeof setTimeout>;
}

export class ConnectionPool {
  private readonly entries = new Map<string, Connection>();
  private readonly retiring = new Set<Promise<void>>();
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly allowedLoopbackHosts: ReadonlySet<string>;
  private active = 0;
  private closed = false;
  private cleanupFailures = 0;
  private closing: Promise<void> | undefined;
  private readonly dispatcher: Agent;

  constructor(private readonly input: UpstreamProviderInput) {
    if (!Object.values(input.limits).every((value) => Number.isSafeInteger(value) && value > 0)) {
      throw new GatewayError("upstream_limits_invalid", "Upstream limits must be positive safe integers.");
    }
    this.dispatcher = new Agent({ headersTimeout: input.transport.no_time_limit, bodyTimeout: input.transport.no_time_limit });
    this.allowedOrigins = new Set(input.allowed_origins);
    this.allowedLoopbackHosts = new Set(input.allowed_loopback_hosts);
  }

  private dispose(entry: Connection): Promise<void> {
    if (entry.disposal !== undefined) return entry.disposal;
    entry.closed = true;
    clearTimeout(entry.idle_timer);
    entry.disposal = Promise.resolve().then(async () => {
      try {
        entry.lifetime.abort(entry.failure ?? new GatewayError("upstream_closed", "The upstream connection was closed by the gateway."));
        await abortable(entry.client.close(), AbortSignal.timeout(this.input.limits.connect_timeout_ms));
      } catch {
        this.cleanupFailures += 1;
      }
    });
    return entry.disposal;
  }

  private retire(entry: Connection): Promise<void> {
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    const disposal = this.dispose(entry);
    if (!this.retiring.has(disposal)) {
      this.retiring.add(disposal);
      void disposal.then(() => { this.retiring.delete(disposal); }, () => { this.retiring.delete(disposal); });
    }
    return disposal;
  }

  private reserve(target: ResolvedUpstream): Connection {
    const signature = JSON.stringify([target.definition.id, target.definition.kind, target.definition.resource, target.endpoint]);
    const existing = this.entries.get(target.connection_key);
    if (existing !== undefined && !existing.closed) {
      if (existing.signature !== signature) {
        throw new GatewayError("upstream_connection_mismatch", "The upstream connection key does not match its target.");
      }
      if (existing.unhealthy) {
        throw new GatewayError("upstream_connection_recovering", "The upstream connection is draining after a failure. Try again after its active request finishes.");
      }
      clearTimeout(existing.idle_timer);
      if (existing.active === 0) delete existing.transport_error;
      existing.active += 1;
      return existing;
    }
    if (existing !== undefined) this.entries.delete(existing.key);
    const endpoint = admittedEndpoint(target, this.allowedOrigins, this.allowedLoopbackHosts);
    let previous = Promise.resolve();
    if (this.entries.size >= this.input.limits.max_connections) {
      const idle = [...this.entries.values()].filter((entry) => entry.active === 0).sort((left, right) => left.last_used - right.last_used)[0];
      if (idle === undefined) {
        throw new GatewayError("upstream_capacity_reached", "All configured upstream connection slots are busy. Try again after an active request finishes.");
      }
      previous = this.retire(idle);
    }
    const client = new Client(this.input.identity, { capabilities: {} });
    const entry: Connection = {
      key: target.connection_key,
      signature,
      client,
      lifetime: new AbortController(),
      ready: Promise.resolve(),
      connected: false,
      active: 1,
      last_used: Date.now(),
      closed: false,
      unhealthy: false,
    };
    const transport = new StreamableHTTPClientTransport(endpoint, {
      fetch: createUpstreamFetch({
        target,
        endpoint,
        credentials: this.input.credentials,
        ...(this.input.authorize_private_request === undefined ? {} : { authorize_private_request: this.input.authorize_private_request }),
        limits: this.input.limits,
        transport: this.input.transport,
        dispatcher: this.dispatcher,
        lifetime: entry.lifetime.signal,
      }),
      onInsufficientScope: "throw",
    });
    client.onerror = (error) => {
      entry.transport_error = upstreamError(error, "transport");
    };
    client.onclose = () => {
      const expected = entry.closed;
      entry.closed = true;
      clearTimeout(entry.idle_timer);
      if (!expected) {
        entry.failure ??= new GatewayError("upstream_connection_closed", "The upstream connection closed unexpectedly.", entry.transport_error === undefined ? undefined : {
          last_transport_error: entry.transport_error.code,
          ...entry.transport_error.details,
        });
      }
      if (entry.connected || expected) entry.lifetime.abort(entry.failure);
      if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    };
    this.entries.set(entry.key, entry);
    entry.ready = previous.then(async () => {
      const signal = deadlineSignal(this.input.limits.connect_timeout_ms, entry.lifetime.signal);
      signal.throwIfAborted();
      await abortable(client.connect(transport, {
        signal,
        timeout: this.input.limits.connect_timeout_ms,
        maxTotalTimeout: this.input.limits.connect_timeout_ms,
      }), signal);
      entry.connected = true;
      if (entry.closed) throw entry.failure ?? new GatewayError("upstream_connection_closed", "The upstream connection closed during initialization.");
    }).catch((error: unknown) => {
      const failure = upstreamError(error, "connection");
      if (entry.failure === undefined || entry.failure.code === "upstream_connection_closed" || entry.failure.code === "upstream_cancelled") entry.failure = failure;
      void this.retire(entry);
      throw entry.failure;
    });
    void entry.ready.catch(() => undefined);
    return entry;
  }

  async use<T>(target: ResolvedUpstream, signal: AbortSignal | undefined, operation: (client: Client, signal: AbortSignal) => Promise<T>): Promise<T> {
    if (signal?.aborted) throw new GatewayError("upstream_cancelled", "The upstream request was cancelled by its caller.");
    if (this.closed) throw new GatewayError("upstream_closed", "The upstream provider has closed.");
    if (this.active >= this.input.limits.max_concurrent_requests) {
      throw new GatewayError("upstream_busy", "The upstream request limit has been reached. Try again after an active request finishes.");
    }
    this.active += 1;
    let entry: Connection | undefined;
    try {
      entry = this.reserve(target);
      const operationSignal = AbortSignal.any(signal === undefined ? [] : [signal]);
      await abortable(entry.ready, operationSignal);
      if (entry.failure !== undefined) throw entry.failure;
      if (entry.closed) throw new GatewayError("upstream_connection_closed", "The upstream connection closed before the request could run.");
      operationSignal.throwIfAborted();
      return await abortable(operation(entry.client, operationSignal), operationSignal);
    } catch (error) {
      if (signal?.aborted) throw new GatewayError("upstream_cancelled", "The upstream request was cancelled by its caller.");
      const failure = upstreamError(error, "request");
      if (entry?.failure !== undefined && (failure.code === "upstream_cancelled" || failure.code === "upstream_connection_closed")) throw entry.failure;
      if (this.closed) throw new GatewayError("upstream_closed", "The upstream provider has closed.");
      if (entry !== undefined && !(error instanceof GatewayError) && !(error instanceof ProtocolError)) entry.unhealthy = true;
      throw failure;
    } finally {
      this.active -= 1;
      if (entry !== undefined) {
        entry.active -= 1;
        entry.last_used = Date.now();
        if (entry.active === 0 && !entry.closed) {
          delete entry.transport_error;
          if (entry.unhealthy) {
            void this.retire(entry);
          } else {
            const idleEntry = entry;
            entry.idle_timer = setTimeout(() => { void this.retire(idleEntry); }, this.input.limits.idle_timeout_ms);
            entry.idle_timer.unref();
          }
        }
      }
    }
  }

  close(): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    this.closed = true;
    const entries = [...this.entries.values()];
    this.entries.clear();
    const disposals = new Set([...this.retiring, ...entries.map((entry) => this.dispose(entry))]);
    this.closing = Promise.all(disposals).then(() => this.dispatcher.close()).then(() => {
      if (this.cleanupFailures > 0) {
        throw new GatewayError("upstream_cleanup_failed", "An upstream connection did not close cleanly within its configured time limit.");
      }
    });
    return this.closing;
  }
}
