import { addAbortListener } from "node:events";
import { ProtocolError, type Client, type Transport } from "@modelcontextprotocol/client";
import { GatewayError, type ResolvedUpstream, type UpstreamLimits } from "@spotultra/gateway-core";
import { abortable, deadlineSignal, upstreamError } from "./abort.js";
import { lifecycleConfig } from "./config.js";

const { codes, messages, operations } = lifecycleConfig.errors;

interface ConnectionFactory {
  prepare(target: ResolvedUpstream): (lifetime: AbortSignal) => { client: Client; transport: Transport };
  close(): Promise<void>;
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
  private readonly waiting = new Set<(error?: GatewayError) => void>();
  private active = 0;
  private closed = false;
  private cleanupFailures = 0;
  private closing: Promise<void> | undefined;
  private readonly factory: ConnectionFactory;

  constructor(private readonly limits: UpstreamLimits, factory: () => ConnectionFactory) {
    if (!Object.values(limits).every((value) => Number.isSafeInteger(value) && value > 0)) {
      throw new GatewayError(codes.limits_invalid, messages.limits_invalid);
    }
    this.factory = factory();
  }

  private dispose(entry: Connection): Promise<void> {
    if (entry.disposal !== undefined) return entry.disposal;
    entry.closed = true;
    clearTimeout(entry.idle_timer);
    entry.disposal = Promise.resolve().then(async () => {
      try {
        entry.lifetime.abort(entry.failure ?? new GatewayError(codes.closed, messages.closed_by_gateway));
        await abortable(entry.client.close(), AbortSignal.timeout(this.limits.connect_timeout_ms));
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
        throw new GatewayError(codes.connection_mismatch, messages.connection_mismatch);
      }
      if (existing.unhealthy) {
        throw new GatewayError(codes.connection_recovering, messages.connection_recovering);
      }
      clearTimeout(existing.idle_timer);
      if (existing.active === 0) delete existing.transport_error;
      existing.active += 1;
      return existing;
    }
    if (existing !== undefined) this.entries.delete(existing.key);
    const create = this.factory.prepare(target);
    let previous = Promise.resolve();
    if (this.entries.size >= this.limits.max_connections) {
      const idle = [...this.entries.values()].filter((entry) => entry.active === 0).sort((left, right) => left.last_used - right.last_used)[0];
      if (idle === undefined) {
        throw new GatewayError(codes.capacity_reached, messages.capacity_reached);
      }
      previous = this.retire(idle);
    }
    const lifetime = new AbortController();
    const { client, transport } = create(lifetime.signal);
    const entry: Connection = {
      key: target.connection_key,
      signature,
      client,
      lifetime,
      ready: Promise.resolve(),
      connected: false,
      active: 1,
      last_used: Date.now(),
      closed: false,
      unhealthy: false,
    };
    client.onerror = (error) => {
      entry.transport_error = upstreamError(error, operations.transport);
    };
    client.onclose = () => {
      const expected = entry.closed;
      entry.closed = true;
      clearTimeout(entry.idle_timer);
      if (!expected) {
        entry.failure ??= new GatewayError(codes.connection_closed, messages.connection_closed, entry.transport_error === undefined ? undefined : {
          last_transport_error: entry.transport_error.code,
          ...entry.transport_error.details,
        });
      }
      if (entry.connected || expected) entry.lifetime.abort(entry.failure);
      if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    };
    this.entries.set(entry.key, entry);
    entry.ready = previous.then(async () => {
      const signal = deadlineSignal(this.limits.connect_timeout_ms, entry.lifetime.signal);
      signal.throwIfAborted();
      await abortable(client.connect(transport, {
        signal,
        timeout: this.limits.connect_timeout_ms,
        maxTotalTimeout: this.limits.connect_timeout_ms,
      }), signal);
      entry.connected = true;
      if (entry.closed) throw entry.failure ?? new GatewayError(codes.connection_closed, messages.closed_during_initialization);
    }).catch((error: unknown) => {
      const failure = upstreamError(error, operations.connection);
      if (entry.failure === undefined || entry.failure.code === codes.connection_closed || entry.failure.code === codes.cancelled) entry.failure = failure;
      void this.retire(entry);
      throw entry.failure;
    });
    void entry.ready.catch(() => undefined);
    return entry;
  }

  private acquireSlot(signal: AbortSignal | undefined): Promise<void> {
    if (signal?.aborted) throw new GatewayError(codes.cancelled, messages.caller_cancelled);
    if (this.closed) throw new GatewayError(codes.closed, messages.provider_closed);
    if (this.active < this.limits.max_concurrent_requests) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const settle = (error?: GatewayError): void => {
        this.waiting.delete(settle);
        subscription?.[Symbol.dispose]();
        if (error === undefined) resolve();
        else reject(error);
      };
      const subscription = signal && addAbortListener(signal, () => settle(new GatewayError(codes.cancelled, messages.caller_cancelled)));
      this.waiting.add(settle);
    });
  }

  private releaseSlot(): void {
    const next = this.waiting.values().next();
    if (next.done) this.active -= 1;
    else next.value();
  }

  async use<T>(target: ResolvedUpstream, signal: AbortSignal | undefined, operation: (client: Client, signal: AbortSignal) => Promise<T>): Promise<T> {
    await this.acquireSlot(signal);
    let entry: Connection | undefined;
    try {
      if (signal?.aborted) throw new GatewayError(codes.cancelled, messages.caller_cancelled);
      if (this.closed) throw new GatewayError(codes.closed, messages.provider_closed);
      entry = this.reserve(target);
      const operationSignal = AbortSignal.any(signal === undefined ? [] : [signal]);
      await abortable(entry.ready, operationSignal);
      if (entry.failure !== undefined) throw entry.failure;
      if (entry.closed) throw new GatewayError(codes.connection_closed, messages.closed_before_request);
      operationSignal.throwIfAborted();
      return await abortable(operation(entry.client, operationSignal), operationSignal);
    } catch (error) {
      if (signal?.aborted) throw new GatewayError(codes.cancelled, messages.caller_cancelled);
      const failure = upstreamError(error, operations.request);
      if (entry?.failure !== undefined && (failure.code === codes.cancelled || failure.code === codes.connection_closed)) throw entry.failure;
      if (this.closed) throw new GatewayError(codes.closed, messages.provider_closed);
      if (entry !== undefined && !(error instanceof GatewayError) && !(error instanceof ProtocolError)) entry.unhealthy = true;
      throw failure;
    } finally {
      this.releaseSlot();
      if (entry !== undefined) {
        entry.active -= 1;
        entry.last_used = Date.now();
        if (entry.active === 0 && !entry.closed) {
          delete entry.transport_error;
          if (entry.unhealthy) {
            void this.retire(entry);
          } else {
            const idleEntry = entry;
            entry.idle_timer = setTimeout(() => { void this.retire(idleEntry); }, this.limits.idle_timeout_ms);
            entry.idle_timer.unref();
          }
        }
      }
    }
  }

  close(): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    this.closed = true;
    for (const settle of this.waiting) settle(new GatewayError(codes.closed, messages.provider_closed));
    const entries = [...this.entries.values()];
    this.entries.clear();
    const disposals = new Set([...this.retiring, ...entries.map((entry) => this.dispose(entry))]);
    this.closing = Promise.all(disposals).then(() => this.factory.close()).then(() => {
      if (this.cleanupFailures > 0) {
        throw new GatewayError(codes.cleanup_failed, messages.cleanup_failed);
      }
    });
    return this.closing;
  }
}
