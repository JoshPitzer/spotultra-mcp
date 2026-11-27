import { InsufficientScopeError, ProtocolError, SdkError, SdkErrorCode, SdkHttpError, UnauthorizedError } from "@modelcontextprotocol/client";
import { contractsConfig, GatewayError, type JsonValue } from "@spotultra/gateway-core";
import { lifecycleConfig } from "./config.js";

const shared = contractsConfig.errors.codes;
const { codes, messages, timeout_error_names: timeoutErrorNames } = lifecycleConfig.errors;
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

function jsonCopy(value: unknown): JsonValue | undefined {
  try {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? undefined : JSON.parse(encoded) as JsonValue;
  } catch {
    return undefined;
  }
}

export function upstreamError(error: unknown, operation: string): GatewayError {
  if (error instanceof GatewayError) return error;
  if (error instanceof UnauthorizedError) {
    return new GatewayError(codes.authentication_required, messages.authentication_required);
  }
  if (error instanceof InsufficientScopeError) {
    return new GatewayError(codes.permission_required, messages.permission_required);
  }
  if (error instanceof SdkHttpError) {
    const text = error.data.text;
    return new GatewayError(codes.http_error, messages.http_error, { http_status: error.data.status, ...(typeof text === "string" && text.length > 0 ? { response_text: text } : {}) });
  }
  if (error instanceof ProtocolError) {
    const data = jsonCopy(error.data);
    return new GatewayError(codes.protocol_error, messages.protocol_error, { protocol_code: error.code, protocol_message: error.message, ...(data === undefined ? {} : { protocol_data: data }) });
  }
  if (error instanceof SdkError && error.code === SdkErrorCode.ConnectionClosed) {
    return new GatewayError(codes.connection_closed, messages.connection_closed);
  }
  if ((error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) || (error instanceof DOMException && timeoutErrorNames.includes(error.name))) {
    return new GatewayError(codes.cancelled, messages.operation_timed_out);
  }
  return new GatewayError(shared.upstream_unavailable, messages.unavailable_parts.join(operation));
}
