import { GatewayError } from "../contracts/errors.js";
import { digestJson } from "../contracts/json.js";
import type { ResolvedUpstream, UpstreamDefinition } from "../contracts/types.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const PLACEHOLDER = /\{([^{}]+)\}/gu;

export function resolveUpstream(
  definitions: readonly UpstreamDefinition[],
  serverId: string,
  supplied: Readonly<Record<string, string>> | undefined,
): ResolvedUpstream {
  const definition = definitions.find((server) => server.id === serverId);
  if (!definition) throw new GatewayError("server_not_found", "The selected upstream is not in the configured catalog.");
  const context = supplied ?? {};
  if (Object.keys(context).some((key) => !definition.context.includes(key))) {
    throw new GatewayError("context_invalid", "Only the selected upstream's declared context fields are accepted.");
  }
  for (const key of definition.context) {
    if (!Object.hasOwn(context, key) || !UUID.test(context[key]!)) {
      throw new GatewayError("context_required", "The selected upstream requires UUID context values.", {
        required_context: [...definition.context],
      });
    }
  }
  const endpoint = definition.endpoint.replace(PLACEHOLDER, (_match, key: string) => {
    if (!definition.context.includes(key)) {
      throw new GatewayError("catalog_invalid", "The upstream template contains an undeclared context field.");
    }
    return encodeURIComponent(context[key]!);
  });
  if (/[{}]/u.test(endpoint)) throw new GatewayError("catalog_invalid", "The upstream endpoint template is incomplete.");
  return {
    definition,
    endpoint,
    connection_key: digestJson({ id: definition.id, kind: definition.kind, endpoint, resource: definition.resource }),
  };
}
