import { Agent } from "undici";
import { StreamableHTTPClientTransport, type StreamableHTTPClientTransportOptions } from "@modelcontextprotocol/client";
import type { CredentialProvider, ResolvedUpstream, UpstreamLimits } from "@spotultra/gateway-core";
import { streamableHttpConfig } from "./config.js";
import { admittedEndpoint, createUpstreamFetch, type PrivateRequestAuthorizer, type UpstreamTransportSettings } from "./fetch.js";

export interface HttpTransportInput {
  readonly credentials: CredentialProvider;
  readonly authorize_private_request?: PrivateRequestAuthorizer;
  readonly private_headers?: () => Readonly<Record<string, string>>;
  readonly limits: UpstreamLimits;
  readonly transport: UpstreamTransportSettings;
  readonly allowed_origins: readonly string[];
  readonly allowed_loopback_hosts: readonly string[];
}

export function httpConnections(input: HttpTransportInput) {
  const dispatcher = new Agent({ headersTimeout: input.transport.no_time_limit, bodyTimeout: input.transport.no_time_limit });
  const origins = new Set(input.allowed_origins);
  const hosts = new Set(input.allowed_loopback_hosts);
  return {
    prepare(target: ResolvedUpstream) {
      const endpoint = admittedEndpoint(target, origins, hosts, input.transport.private_kind);
      return (lifetime: AbortSignal) => new StreamableHTTPClientTransport(endpoint, {
        fetch: createUpstreamFetch({ ...input, endpoint, target, dispatcher, lifetime }),
        onInsufficientScope: streamableHttpConfig.session.insufficient_scope as NonNullable<StreamableHTTPClientTransportOptions["onInsufficientScope"]>,
      });
    },
    close: () => dispatcher.close(),
  };
}
