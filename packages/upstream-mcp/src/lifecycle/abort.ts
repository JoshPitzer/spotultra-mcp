import { InsufficientScopeError, ProtocolError, SdkError, SdkErrorCode, SdkHttpError, UnauthorizedError } from "@modelcontextprotocol/client";
import { GatewayError } from "@spotultra/gateway-core";

export function deadlineSignal(timeout: number, ...signals: (AbortSignal | undefined)[]): AbortSignal {
  return AbortSignal.any([AbortSignal.timeout(timeout), ...signals.filter((signal): signal is AbortSignal => signal !== undefined)]);
}

export async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  const failure = (): GatewayError => signal.reason instanceof GatewayError
    ? signal.reason
    : new GatewayError("upstream_cancelled", "The upstream operation was cancelled or exceeded its time limit.");
  if (signal.aborted) {
    void operation.catch(() => undefined);
    throw failure();
  }
  let abort: (() => void) | undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(failure());
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([operation, cancelled]);
  } finally {
    if (abort !== undefined) signal.removeEventListener("abort", abort);
  }
}

export function upstreamError(error: unknown, operation: string): GatewayError {
  if (error instanceof GatewayError) return error;
  if (error instanceof UnauthorizedError) {
    return new GatewayError("upstream_authentication_required", "The upstream server did not accept the current sign-in. Sign in explicitly and verify the selected application and tenant.");
  }
  if (error instanceof InsufficientScopeError) {
    return new GatewayError("upstream_permission_required", "The upstream server requires permissions not available to the current sign-in. Review the application permissions and tenant policy.");
  }
  if (error instanceof SdkHttpError) {
    return new GatewayError("upstream_http_error", "The upstream server returned an unsuccessful HTTP status.", { http_status: error.data.status });
  }
  if (error instanceof ProtocolError) {
    return new GatewayError("upstream_protocol_error", "The upstream server refused the MCP operation or returned an invalid protocol result.", { protocol_code: error.code });
  }
  if (error instanceof SdkError && error.code === SdkErrorCode.ConnectionClosed) {
    return new GatewayError("upstream_connection_closed", "The upstream connection closed unexpectedly.");
  }
  if ((error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) || (error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError"))) {
    return new GatewayError("upstream_cancelled", "The upstream operation was cancelled or exceeded its configured time limit.");
  }
  return new GatewayError("upstream_unavailable", `The upstream ${operation} did not complete. Check sign-in, permissions, endpoint availability, and the upstream requirements.`);
}
