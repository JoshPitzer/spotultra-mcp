import { contractsConfig } from "../contracts/config.js";
import { GatewayError } from "../contracts/errors.js";
import { digestJson } from "../contracts/json.js";
import type { ResolvedUpstream, UpstreamDefinition } from "../contracts/types.js";
import { catalogConfig } from "./config.js";

const { codes, members, messages } = catalogConfig.errors;
const { members: replyMembers } = contractsConfig.replies;
const { patterns } = catalogConfig;
const UUID = new RegExp(patterns.uuid.source, patterns.uuid.flags);
const PLACEHOLDER = new RegExp(patterns.placeholder.source, patterns.placeholder.flags);
const TEMPLATE_BRACE = new RegExp(patterns.template_brace.source, patterns.template_brace.flags);

export function resolveUpstream(
  definitions: readonly UpstreamDefinition[],
  serverId: string,
  supplied: Readonly<Record<string, string>> | undefined,
): ResolvedUpstream {
  const definition = definitions.find((server) => server.id.toLowerCase() === serverId.toLowerCase());
  if (!definition) throw new GatewayError(codes.server_not_found, messages.server_not_found);
  const context = supplied ?? {};
  const refused = Object.keys(context).find((key) => !definition.context.includes(key));
  if (refused !== undefined) {
    throw new GatewayError(codes.context_invalid, definition.context.length === 0 ? messages.context_none : messages.context_invalid, {
      [replyMembers.server_id]: definition.id,
      field: refused,
      [members.accepted_context]: [...definition.context],
    });
  }
  for (const key of definition.context) {
    if (!Object.hasOwn(context, key) || !UUID.test(context[key]!)) {
      throw new GatewayError(codes.context_required, messages.context_required, {
        [members.required_context]: [...definition.context],
      });
    }
  }
  const endpoint = definition.endpoint.replace(PLACEHOLDER, (_match, key: string) => {
    if (!definition.context.includes(key)) {
      throw new GatewayError(codes.catalog_invalid, messages.template_undeclared);
    }
    return encodeURIComponent(context[key]!);
  });
  if (TEMPLATE_BRACE.test(endpoint)) throw new GatewayError(codes.catalog_invalid, messages.template_incomplete);
  return {
    definition,
    context: Object.freeze(Object.fromEntries(definition.context.map((key) => [key, context[key]!]))),
    endpoint,
    connection_key: digestJson({ id: definition.id, kind: definition.kind, endpoint, resource: definition.resource }),
  };
}
