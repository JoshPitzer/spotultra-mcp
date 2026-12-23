import { executionConfig, type InvocationContext, type JsonObject, type JsonValue, type UpstreamToolPort, type UpstreamToolReply, type WriteRecord } from "@spotultra/server-core";
import type { ToolRoute } from "../languages/types.js";
import { errors, refuse } from "../shared/errors.js";
import { serviceErrorText } from "../tables/read.js";
import { changes, failureError, outcomes, retryChoice, shownDetails, thrownError, toolOutcome } from "./outcome.js";
import type { Answer } from "./types.js";

export interface ToolDependencies {
  readonly tools: UpstreamToolPort;
  readonly writes: Pick<WriteRecord, "send">;
}

interface ToolCall {
  readonly route: ToolRoute;
  readonly input: JsonObject;
  readonly approval: string | undefined;
  readonly context: InvocationContext;
  readonly signal: AbortSignal | undefined;
}

async function sent({ tools, writes }: ToolDependencies, { route, input, approval, context, signal }: ToolCall): Promise<{ readonly reply: UpstreamToolReply; readonly beside: JsonObject }> {
  const request = { server: route.tool.server, tool: route.tool.name, arguments: input };
  const { effect, rejection } = route.tool;
  const recorded = changes(effect);
  if (!recorded && approval !== undefined) refuse(errors.confirmation_invalid);
  try {
    if (!recorded) return { reply: await tools.call(request, signal), beside: {} };
    const { reply, ...record } = await writes.send(request, context, approval, () => tools.call(request, signal), (answer) => toolOutcome(answer, rejection));
    return { reply, beside: retryChoice(record as JsonObject) };
  } catch (error) { throw thrownError(error, effect); }
}

export async function callTool(dependencies: ToolDependencies, call: ToolCall): Promise<Answer> {
  const { reply, beside } = await sent(dependencies, call);
  const { effect, rejection } = call.route.tool;
  const outcome = beside[executionConfig.arguments.retry_confirmation] === undefined ? toolOutcome(reply, rejection) : outcomes.unknown;
  if ("content" in reply) {
    const content = reply.content as JsonValue[];
    if (!reply.is_error) return { content, beside };
    throw failureError({ outcome, text: serviceErrorText(content, call.route.result), details: {} }, effect, beside);
  }
  const { protocol_message: message } = reply.details;
  throw failureError({ outcome, text: typeof message === "string" ? message : reply.message, details: shownDetails(reply.details, reply.code) }, effect, beside);
}
