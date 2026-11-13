import { GatewayError } from "@spotultra/gateway-core";

interface MsalOperation {
  signal: AbortSignal;
  start: () => void;
  cancel: () => void;
}

function cancellation(signal: AbortSignal): GatewayError {
  return signal.reason instanceof GatewayError
    ? signal.reason
    : new GatewayError("auth_cancelled", "Authentication was cancelled.");
}

export class MsalOperationLane {
  private active: MsalOperation | undefined;
  private readonly pending: MsalOperation[] = [];

  run<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    if (signal.aborted) return Promise.reject(cancellation(signal));
    if (this.active?.signal.aborted) {
      return Promise.reject(new GatewayError("auth_cache_busy", "Authentication cache is waiting for a previous operation to finish."));
    }
    return new Promise<T>((resolve, reject) => {
      const job: MsalOperation = {
        signal,
        start: () => {
          this.active = job;
          void (async () => {
            try {
              if (signal.aborted) throw cancellation(signal);
              const value = await operation();
              if (signal.aborted) throw cancellation(signal);
              resolve(value);
            } catch (error) {
              reject(signal.aborted ? cancellation(signal) : error);
            } finally {
              signal.removeEventListener("abort", job.cancel);
              this.active = undefined;
              this.drain();
            }
          })();
        },
        cancel: () => {
          reject(cancellation(signal));
          const index = this.pending.indexOf(job);
          if (index !== -1) {
            this.pending.splice(index, 1);
            signal.removeEventListener("abort", job.cancel);
          }
        }
      };
      signal.addEventListener("abort", job.cancel, { once: true });
      this.pending.push(job);
      this.drain();
    });
  }

  private drain(): void {
    if (this.active) return;
    this.pending.shift()?.start();
  }
}
