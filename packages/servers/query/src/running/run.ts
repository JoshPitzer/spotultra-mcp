import { errorFields, executionConfig, shared, valueAt, type InvocationContext, type JsonObject } from "@spotultra/server-core";
import { languagesConfig } from "../languages/config.js";
import { fill } from "../languages/fill.js";
import { routeFor } from "../languages/route.js";
import type { Language, Lookup, OperationRoute, Route } from "../languages/types.js";
import type { ResultStore, SavedResult } from "../results/store.js";
import { errors, queryError, refuse, ResultUnread, ServiceFailure, StatementRejected } from "../shared/errors.js";
import { readTables } from "../tables/read.js";
import { callOperation, type OperationDependencies } from "./operation.js";
import { failureError, outcomes, reasonOf, repeatError, retryChoice, shownDetails, type Failure } from "./outcome.js";
import { callTool, type ToolDependencies } from "./tool.js";
import type { Answer } from "./types.js";

export interface RunRequest {
  readonly language: string;
  readonly workspace: string;
  readonly resource: string;
  readonly query: string;
  readonly retry_confirmation?: string;
}

interface RunDependencies extends OperationDependencies, ToolDependencies {
  readonly languages: ReadonlyMap<string, Language>;
  readonly results: Pick<ResultStore, "save">;
}

interface RunResult {
  readonly saved: SavedResult;
  readonly beside: JsonObject;
}

type Values = Readonly<Record<string, string>>;

async function lookedUp(dependencies: OperationDependencies, { operation, input, returns }: Lookup, given: Values, context: InvocationContext, signal: AbortSignal): Promise<Values> {
  let reply;
  try { reply = await callOperation(dependencies, { operation, input: fill(input, given), context, signal }); }
  catch (error) { throw queryError(errors.lookup_failed, [reasonOf(error)]); }
  if ("failure" in reply) throw queryError(errors.lookup_failed, [reply.failure.text], reply.failure.details);
  const { body } = reply;
  return Object.fromEntries(Object.entries(returns).map(([name, path]) => {
    const value = valueAt(body, path);
    return [name, typeof value === "string" && value.length > 0 ? value : refuse(errors.lookup_incomplete, name)];
  }));
}

function serviceFailure({ body }: ServiceFailure, { corpus }: OperationDependencies): Failure {
  const { success_status: success } = shared.http;
  const fields = errorFields({ status: success.minimum, headers: {}, body }, executionConfig.settings.limits.json_max_depth, corpus.diagnostics) as JsonObject;
  const text = [fields.error_message, fields.error_code].find((value) => typeof value === "string") ?? JSON.stringify(body);
  return { outcome: outcomes.answered, text, details: shownDetails(fields) };
}

function unread(dependencies: OperationDependencies, error: unknown, route: Route, beside?: JsonObject): Error {
  if (error instanceof ServiceFailure) return failureError(serviceFailure(error, dependencies), route, beside);
  if (error instanceof StatementRejected) return failureError({ outcome: outcomes.answered, text: error.message, details: {} }, route, beside);
  return queryError(errors.result_unread, [reasonOf(error)], {}, beside);
}

async function answered(dependencies: OperationDependencies, route: OperationRoute, input: JsonObject, approval: string | undefined, context: InvocationContext, signal: AbortSignal): Promise<Answer> {
  let reply;
  try { reply = await callOperation(dependencies, { operation: route.operation, input, approval, context, signal }); }
  catch (error) { throw error instanceof ResultUnread ? unread(dependencies, error, route) : failureError({ outcome: outcomes.refused, text: reasonOf(error), details: {} }, route); }
  if ("body" in reply) return { content: reply.body, beside: {} };
  throw repeatError(reply.code, reply.document) ?? failureError(reply.failure, route, retryChoice(reply.document));
}

export async function runStatement(dependencies: RunDependencies, request: RunRequest, context: InvocationContext, signal: AbortSignal): Promise<RunResult> {
  const language = dependencies.languages.get(request.language) ?? refuse(errors.language_unknown, request.language, [...dependencies.languages.keys()].join(languagesConfig.list_separator));
  const { query, retry_confirmation: approval } = request;
  const given = Object.fromEntries(Object.entries(request).filter(([name]) => languagesConfig.given.includes(name)));
  const found = language.lookup === undefined ? {} : await lookedUp(dependencies, language.lookup, given, context, signal);
  const route = routeFor(language, query);
  const input = fill(route.input, { ...found, ...given });
  const { content, beside } = "tool" in route
    ? await callTool(dependencies, { route, input, approval, context, signal })
    : await answered(dependencies, route, input, approval, context, signal);
  try {
    return { saved: await dependencies.results.save(request.language, readTables(content, route.result, route.row_limit), context, signal), beside };
  } catch (error) { throw unread(dependencies, error, route, beside); }
}
