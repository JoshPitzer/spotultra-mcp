import { GatewayError } from "@spotultra/gateway-core";

export async function bounded<T>(operation: (assertActive: () => void, deadlineSignal: AbortSignal) => Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  const scope = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectCancellation: ((error: GatewayError) => void) | undefined;
  const assertActive = (): void => {
    if (scope.signal.aborted) throw scope.signal.reason;
  };
  const abort = (reason: GatewayError): void => {
    if (scope.signal.aborted) return;
    scope.abort(reason);
    rejectCancellation?.(reason);
  };
  const cancel = (): void => abort(signal?.reason instanceof GatewayError
    ? signal.reason
    : new GatewayError("auth_cancelled", "Authentication was cancelled."));
  if (signal?.aborted) {
    cancel();
    assertActive();
  }
  const limit = new Promise<never>((_, reject) => {
    rejectCancellation = reject;
    timer = setTimeout(() => abort(new GatewayError("auth_timeout", "Authentication exceeded its configured time limit.")), timeoutMs);
    signal?.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        assertActive();
        return operation(assertActive, scope.signal);
      }).then((value) => {
        assertActive();
        return value;
      }),
      limit
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}
