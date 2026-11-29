import type { ResponseIntake } from "../lifecycle/index.js";
import { executionConfig } from "./config.js";

export interface ResponseWirePolicy {
  readonly response_body?: "none";
  readonly response_media_types?: readonly string[];
}

export interface ResponseOverlay extends ResponseIntake {
  readonly evidenceCheck?: boolean;
  readonly headerTracked?: (status: number, headers: Readonly<Record<string, string>>) => boolean;
  readonly no_entity?: boolean;
  readonly media_types?: readonly string[];
}

export function responseWirePolicy(policy: Readonly<Record<string, unknown>> | undefined): ResponseWirePolicy {
  return (policy ?? {}) as ResponseWirePolicy;
}

export function responseOverlay(policy: Readonly<Record<string, unknown>> | undefined): ResponseOverlay {
  const wire = responseWirePolicy(policy);
  return {
    ...(wire.response_body === executionConfig.wire.policy.response_body.none ? { no_entity: true } : {}),
    ...(wire.response_media_types === undefined ? {} : { media_types: wire.response_media_types.map((type) => type.toLowerCase()) }),
  };
}
