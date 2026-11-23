import { GatewayError } from "@spotultra/gateway-core";

export interface ConfiguredError {
  readonly code: string;
  readonly message: string;
}

export function refusal(error: ConfiguredError): GatewayError {
  return new GatewayError(error.code, error.message);
}
