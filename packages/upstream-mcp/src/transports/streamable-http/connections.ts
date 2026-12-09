import { Agent } from "undici";
import { StreamableHTTPClientTransport, type StreamableHTTPClientTransportOptions } from "@modelcontextprotocol/client";
import type { CredentialProvider, ResolvedUpstream } from "@spotultra/gateway-core";
import { admittedEndpoint } from "./admission.js";
import { streamableHttpConfig } from "./config.js";
import { createUpstreamFetch, type PrivateRequestAuthorizer, type UpstreamTransportSettings } from "./fetch.js";

export interface HttpTransportInput {
  readonly credentials: CredentialProvider;
  readonly authorize_private_request?: PrivateRequestAuthorizer;
  readonly private_headers?: () => Readonly<Record<string, string>>;
  readonly transport: UpstreamTransportSettings;
  readonly allowed_origins: readonly string[];
  readonly allowed_origin_patterns?: readonly { readonly source: string; readonly flags: string }[];
  readonly allowed_loopback_hosts: readonly string[];
}

export function httpConnections(input: HttpTransportInput) {
  const dispatcher = new Agent({ headersTimeout: input.transport.no_time_limit, bodyTimeout: input.transport.no_time_limit });
  const origins = new Set(input.allowed_origins);
  const hosts = new Set(input.allowed_loopback_hosts);
  const patterns = (input.allowed_origin_patterns ?? []).map((pattern) => new RegExp(pattern.source, pattern.flags));
  return {
    prepare(target: ResolvedUpstream) {
      const endpoint = admittedEndpoint(target, origins, hosts, input.transport.private_kind, patterns);
      return (lifetime: AbortSignal) => new StreamableHTTPClientTransport(endpoint, {
        fetch: createUpstreamFetch({ ...input, endpoint, target, dispatcher, lifetime }),
        onInsufficientScope: streamableHttpConfig.session.insufficient_scope as NonNullable<StreamableHTTPClientTransportOptions["onInsufficientScope"]>,
      });
    },
    close: () => dispatcher.close(),
  };
}
