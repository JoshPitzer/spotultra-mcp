import { contractsConfig } from "../contracts/config.js";
import { assertActive, GatewayError } from "../contracts/errors.js";
import { attempted, completed } from "../contracts/outcome.js";
import type { CallReply, DiagnosticStore, GatewayLimits, JsonObject, ResolvedUpstream, UpstreamProvider, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { diagnosticReply } from "./diagnostics.js";
import { callReply } from "./result.js";

const shared = contractsConfig.errors.codes;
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

function typed(error: unknown, signal: AbortSignal | undefined, texts: { readonly cancelled: string; readonly failed: string }): GatewayError {
  if (error instanceof GatewayError) return error;
  return signal?.aborted ? new GatewayError(shared.request_cancelled, texts.cancelled) : new GatewayError(shared.upstream_unavailable, texts.failed);
}

export async function callTool(input: CallToolInput): Promise<CallReply> {
  assertActive(input.signal);
  let result: JsonObject;
  try {
    result = await input.services.upstream.callTool(input.target, input.tool.name, input.arguments, input.signal, input.tool);
  } catch (error) {
    throw attempted(typed(error, input.signal, { cancelled: messages.call_interrupted, failed: messages.call_unestablished }));
  }
  try {
    const reply = callReply(result, input.target.definition.tables?.[input.tool.name] ?? []);
    return input.finish(reply.isError ? await diagnosticReply(reply, { server: input.target.definition.id, tool: input.tool.name }, input.limits, input.services.diagnostics) : reply);
  } catch (error) {
    throw completed(typed(error, input.signal, { cancelled: contractsConfig.errors.messages.request_cancelled, failed: messages.upstream_failed }));
  }
}
