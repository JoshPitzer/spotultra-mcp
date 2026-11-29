import type { CapabilityExecution } from "../../ports/index.js";
import { RequestCompositionError } from "../../requests/index.js";
import { executorConfig } from "./config.js";
import { finiteJson, OperationExecutorError } from "../errors.js";
import type { TransportObservation } from "../transport.js";
import { scopeAdvice } from "../scopes.js";
import { appliedWrite } from "../uncertain.js";
import type { ExecutorParts } from "./parts.js";

export type ExecutorStep = (observation: TransportObservation) => Promise<Readonly<Record<string, unknown>>>;

function errorCode(error: unknown): string {
  const code: unknown = error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" ? code : executorConfig.codes.executor_failure;
}

function errorDetails(error: unknown): Readonly<Record<string, unknown>> {
  if (error instanceof OperationExecutorError) return error.details;
  if (error instanceof RequestCompositionError) return { violations: error.violations, ...(error.reason === undefined ? {} : { message: error.reason }), ...error.details };
  return {};
}

export async function run(parts: ExecutorParts, request: unknown, step: ExecutorStep): Promise<CapabilityExecution> {
  const clock = parts.input.now ?? Date.now;
  const started = clock();
  const limits = parts.input.limits;
  const observation: TransportObservation = { attempted: 0, successful_write_response: false, downloads: [] };
  let code: string | null = null;
  let truncated = false;
  let text: string;
  try {
    const document = await step(observation);
    truncated = document.truncated === true;
    text = finiteJson(observation.earlier_write_verified ? { ...document, earlier_write_verified: true, ...(observation.original_write_http_status === undefined ? {} : { original_write_http_status: observation.original_write_http_status }) } : document, limits.result_max_bytes, limits.json_max_depth);
  } catch (error) {
    code = errorCode(error);
    const details = errorDetails(error);
    text = JSON.stringify({ ...details, ...observation.retry_decision, ...scopeAdvice(details, observation.granted), ...appliedWrite(observation, details), code, requests_attempted: observation.attempted, successful_write_response: observation.successful_write_response });
  } finally {
    await Promise.all(observation.downloads.map((body) => body.cancel().catch(() => undefined)));
  }
  return {
    outcome: code === null ? "succeeded" : "refused",
    code,
    text,
    metrics: {
      durationMs: clock() - started,
      inputBytes: Buffer.byteLength(JSON.stringify(request) ?? ""),
      outputBytes: Buffer.byteLength(text),
      statusCode: observation.last_status ?? 0,
      count: observation.attempted,
      success: code === null,
      truncated,
    },
  };
}
