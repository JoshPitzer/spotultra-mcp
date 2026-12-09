import { GatewayError, type ResolvedUpstream } from "@spotultra/gateway-core";
import { streamableHttpConfig } from "./config.js";

const { codes, messages } = streamableHttpConfig.errors;
const { kinds, protocols } = streamableHttpConfig.http;

export function admittedEndpoint(target: ResolvedUpstream, allowedOrigins: ReadonlySet<string>, allowedLoopbackHosts: ReadonlySet<string>, privateKind: string, originPatterns: readonly RegExp[] = []): URL {
  const endpoint = new URL(target.endpoint);
  if (endpoint.username !== "" || endpoint.password !== "" || endpoint.hash !== "" || endpoint.search !== "") {
    throw new GatewayError(codes.endpoint_refused, messages.endpoint_parts);
  }
  if (target.definition.kind === privateKind && target.definition.resource !== null) {
    throw new GatewayError(codes.credential_binding_refused, messages.credential_binding_refused);
  }
  const local = target.definition.kind === privateKind && endpoint.protocol === protocols.private && allowedLoopbackHosts.has(endpoint.hostname);
  const microsoft = target.definition.kind === kinds.microsoft && endpoint.protocol === protocols.microsoft && (allowedOrigins.has(endpoint.origin) || originPatterns.some((pattern) => pattern.test(endpoint.origin)));
  if (!local && !microsoft) {
    throw new GatewayError(codes.endpoint_refused, messages.endpoint_outside_policy);
  }
  return endpoint;
}
