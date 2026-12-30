import { InsufficientScopeError, ProtocolError, SdkError, SdkErrorCode, SdkHttpError, UnauthorizedError } from "@modelcontextprotocol/client";
import { contractsConfig, GatewayError, type JsonObject, type JsonValue } from "@spotultra/gateway-core";
import { lifecycleConfig } from "./config.js";

const shared = contractsConfig.errors.codes;
const { codes, members, messages, timeout_error_names: timeoutErrorNames, detail_message_max_chars: detailMessageMaxChars } = lifecycleConfig.errors;

function jsonCopy(value: unknown): JsonValue | undefined {
  try {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? undefined : JSON.parse(encoded) as JsonValue;
  } catch {
    return undefined;
  }
}

function identity(error: unknown): JsonObject | undefined {
  if (!(error instanceof Error)) return undefined;
  const message = error.message.slice(0, detailMessageMaxChars);
  return error instanceof SdkError ? { [members.sdk_code]: error.code, [members.sdk_message]: message } : { error_name: error.name, error_message: message };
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
    return new GatewayError(codes.http_error, messages.http_error, { [members.http_status]: error.data.status, ...(typeof text === "string" && text.length > 0 ? { response_text: text } : {}) });
  }
  if (error instanceof ProtocolError) {
    const data = jsonCopy(error.data);
    return new GatewayError(codes.protocol_error, messages.protocol_error, { [members.protocol_code]: error.code, [members.protocol_message]: error.message, ...(data === undefined ? {} : { protocol_data: data }) });
  }
  if (error instanceof SdkError && error.code === SdkErrorCode.ConnectionClosed) {
    return new GatewayError(codes.connection_closed, messages.connection_closed);
  }
  if ((error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) || (error instanceof DOMException && timeoutErrorNames.includes(error.name))) {
    return new GatewayError(codes.cancelled, messages.operation_timed_out);
  }
  if (error instanceof SdkError && error.code === SdkErrorCode.InvalidResult) {
    return new GatewayError(codes.result_invalid, messages.result_invalid, identity(error));
  }
  return new GatewayError(shared.upstream_unavailable, messages.unavailable_parts.join(operation), identity(error));
}
