import { contractsConfig } from "../contracts/config.js";
import { assertActive, GatewayError } from "../contracts/errors.js";
import type { DiagnosticStore, GatewayLimits, JsonObject, ResolvedUpstream, UpstreamProvider, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { diagnosticReply } from "./diagnostics.js";
import { withoutDuplicateText } from "./result.js";

const shared = contractsConfig.errors.codes;
const { kinds, execution_outcomes: outcomes } = contractsConfig.replies;
const { messages } = routingConfig.gateway;

interface CallToolInput {
  readonly services: { readonly upstream: UpstreamProvider; readonly diagnostics: DiagnosticStore };
  readonly target: ResolvedUpstream;
  readonly tool: UpstreamTool;
  readonly arguments: JsonObject;
  readonly digest: string;
  readonly origin: JsonObject;
  readonly limits: GatewayLimits;
  readonly signal: AbortSignal | undefined;
  readonly finish: (reply: JsonObject) => JsonObject;
}

export async function callTool(input: CallToolInput): Promise<JsonObject> {
  assertActive(input.signal);
  let result: JsonObject;
  try {
    result = await input.services.upstream.callTool(input.target, input.tool.name, input.arguments, input.signal, input.tool);
  } catch (error) {
    const details: JsonObject = {
      ...(error instanceof GatewayError ? error.details : undefined),
      automatic_retry: false,
      execution_outcome: outcomes.not_established,
    };
    if (error instanceof GatewayError) {
      throw new GatewayError(error.code, error.message, details);
    }
    if (input.signal?.aborted) {
      throw new GatewayError(shared.request_cancelled, messages.call_interrupted, details);
    }
    throw new GatewayError(shared.upstream_unavailable, messages.call_unestablished, details);
  }
  try {
    const reply: JsonObject = { kind: kinds.tool_result, ...input.origin, tool: input.tool.name, schema_sha256: input.digest, result: withoutDuplicateText(result) };
    return input.finish(result.isError === true ? await diagnosticReply(reply, input.limits, input.services.diagnostics) : reply);
  } catch (error) {
    if (error instanceof GatewayError) {
      throw new GatewayError(error.code, error.message, { ...error.details, upstream_call_completed: true });
    }
    throw error;
  }
}
