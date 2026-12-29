import { contractsConfig } from "@spotultra/gateway-core";

const abortEvent = contractsConfig.platform.events.abort;

export async function abortable<T>(promise: Promise<T>, signal: AbortSignal, failure: () => Error): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    throw failure();
  }
  let abort: (() => void) | undefined;
  const cancellation = new Promise<never>((_resolve, reject) => {
    abort = () => reject(failure());
    signal.addEventListener(abortEvent, abort, { once: true });
  });
  try {
    return await Promise.race([promise, cancellation]);
  } finally {
    if (abort) signal.removeEventListener(abortEvent, abort);
  }
}
