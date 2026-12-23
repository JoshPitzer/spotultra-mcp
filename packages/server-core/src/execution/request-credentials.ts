import { lanes, type ExecutionLane } from "./identity.js";
import type { InvocationContext, OperationExecutorInput, ProviderPolicy } from "../ports/index.js";
import type { LifecycleRequest } from "../lifecycle/index.js";
import type { StreamedBody } from "../requests/index.js";
import { requestsConfig } from "../requests/config.js";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";
import { markCount, withMarksFilled } from "./content.js";
import { OperationExecutorError } from "./errors.js";

const codes = executionConfig.codes;
const transport = executionConfig.transport;
const http = shared.http;
const lineBreak = pattern(shared.patterns.line_break);
const sqlToken = executionConfig.sql_token;
const sqlTokenPattern = pattern(sqlToken.token);
const placeholder = requestsConfig.sql_token.placeholder;

function refuseToken(code: string, message: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new OperationExecutorError(code, { ...details, message });
}

export async function requestToken(input: OperationExecutorInput, context: InvocationContext, lane: ExecutionLane, provider: ProviderPolicy, signal?: AbortSignal): Promise<string> {
  if (provider.optional === true && lane === lanes.delegated) {
    let enabled: readonly string[] | undefined;
    try { enabled = await input.credentials.optional?.(provider.resource); } catch { enabled = undefined; }
    if (enabled === undefined) throw new OperationExecutorError(codes.optional_sign_in_not_enabled, { resource: provider.resource, reason: transport.optional_sign_in_refused });
  }
  let token: string;
  try {
    if (lane === lanes.application) {
      if (!input.credentials.acquireApplication) throw new Error();
      token = await input.credentials.acquireApplication(provider.resource, context, signal);
    } else token = await input.credentials.acquire(provider.resource, context, signal);
    if (typeof token !== "string" || !token.trim() || lineBreak.test(token)) throw new Error();
  } catch (error) {
    const reason = error instanceof ApiOperationsError ? { cause: error.code, message: error.message } : {};
    throw new OperationExecutorError(lane === lanes.application ? codes.application_identity_unavailable : codes.delegated_identity_unavailable, { resource: provider.resource, ...reason });
  }
  return token;
}

export async function filledRequest(input: OperationExecutorInput, context: InvocationContext, lane: ExecutionLane, fill: NonNullable<LifecycleRequest["sql_token"]>, body: LifecycleRequest["body"], headers: Headers, signal?: AbortSignal) {
  let filledToken: string | undefined;
  if (lane !== lanes.delegated) refuseToken(codes.sql_token_identity_refused, sqlToken.messages.identity_refused);
  if (markCount(body, placeholder) !== fill.fills.length) refuseToken(codes.sql_token_unavailable, sqlToken.messages.unplaced);
  try { filledToken = await input.credentials.acquire(sqlToken.resource, context, signal); } catch { filledToken = undefined; }
  if (typeof filledToken !== "string" || !sqlTokenPattern.test(filledToken)) refuseToken(codes.sql_token_unavailable, sqlToken.messages.unavailable);
  const size = Buffer.byteLength(filledToken);
  if (fill.fills.some((entry) => entry.overhead + size > entry.limit)) refuseToken(codes.sql_token_too_large, sqlToken.messages.too_large);
  const filledBody = withMarksFilled(body as string | StreamedBody, placeholder, filledToken);
  body = filledBody;
  headers.set(http.headers.content_length, String(typeof filledBody === "string" ? Buffer.byteLength(filledBody) : filledBody.bytes));
  return { body, filledToken };
}
