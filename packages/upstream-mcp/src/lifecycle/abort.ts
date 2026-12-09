import { contractsConfig, GatewayError } from "@spotultra/gateway-core";
import { lifecycleConfig } from "./config.js";

const { codes, messages } = lifecycleConfig.errors;
const abortEvent = contractsConfig.platform.events.abort;

export function deadlineSignal(timeout: number, ...signals: (AbortSignal | undefined)[]): AbortSignal {
  return AbortSignal.any([AbortSignal.timeout(timeout), ...signals.filter((signal): signal is AbortSignal => signal !== undefined)]);
}

export async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  const failure = (): GatewayError => signal.reason instanceof GatewayError
    ? signal.reason
    : new GatewayError(codes.cancelled, messages.operation_cancelled);
  if (signal.aborted) {
    void operation.catch(() => undefined);
    throw failure();
  }
  let abort: (() => void) | undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(failure());
    signal.addEventListener(abortEvent, abort, { once: true });
  });
  try {
    return await Promise.race([operation, cancelled]);
  } finally {
    if (abort !== undefined) signal.removeEventListener(abortEvent, abort);
  }
}
