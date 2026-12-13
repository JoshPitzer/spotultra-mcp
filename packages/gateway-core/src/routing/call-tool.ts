import { contractsConfig } from "../contracts/config.js";
import { assertActive, GatewayError } from "../contracts/errors.js";
import type { CallReply, DiagnosticStore, GatewayLimits, JsonObject, ResolvedUpstream, UpstreamProvider, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { diagnosticReply } from "./diagnostics.js";
import { callReply } from "./result.js";

const shared = contractsConfig.errors.codes;
const outcomes = contractsConfig.replies.execution_outcomes;
const { messages } = routingConfig.gateway;

interface CallToolInput {
  readonly services: { readonly upstream: UpstreamProvider; readonly diagnostics: DiagnosticStore };
  readonly target: ResolvedUpstream;
  readonly tool: UpstreamTool;
  readonly arguments: JsonObject;
  readonly limits: GatewayLimits;
  readonly signal: AbortSignal | undefined;
  readonly finish: <T extends JsonObject>(reply: T) => T;
}

export async function callTool(input: CallToolInput): Promise<CallReply> {
  assertActive(input.signal);
  let result: JsonObject;
  try {
    result = await input.services.upstream.callTool(input.target, input.tool.name, input.arguments, input.signal, input.tool);
  } catch (error) {
    const details: JsonObject = {
      ...(error instanceof GatewayError ? error.details : undefined),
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
    const reply = callReply(result);
    return input.finish(reply.isError ? await diagnosticReply(reply, { server: input.target.definition.id, tool: input.tool.name }, input.limits, input.services.diagnostics) : reply);
  } catch (error) {
    if (error instanceof GatewayError) {
      throw new GatewayError(error.code, error.message, { ...error.details, upstream_call_completed: true });
    }
    throw error;
  }
}
