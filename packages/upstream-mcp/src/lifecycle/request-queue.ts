import { addAbortListener } from "node:events";
import { GatewayError, type UpstreamLimits } from "@spotultra/gateway-core";
import { lifecycleConfig } from "./config.js";

const { codes, messages } = lifecycleConfig.errors;

export class RequestQueue {
  private readonly waiting = new Set<(error?: GatewayError) => void>();
  private active = 0;
  private admissionClosed = false;

  constructor(private readonly limits: Pick<UpstreamLimits, "max_concurrent_requests">) {}

  get closed(): boolean {
    return this.admissionClosed;
  }

  acquire(signal: AbortSignal | undefined): Promise<void> {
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

  release(): void {
    const next = this.waiting.values().next();
    if (next.done) this.active -= 1;
    else next.value();
  }

  close(): void {
    this.admissionClosed = true;
    for (const settle of this.waiting) settle(new GatewayError(codes.closed, messages.provider_closed));
  }
}
