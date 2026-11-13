import type { LoadedOperationContract } from "../../contracts/index.js";
import type { FailedRequest, LifecycleResponse, LifecycleResult } from "../../lifecycle/index.js";
import type { RequestEnum } from "../../ports/index.js";
import type { InvocationContext } from "../../ports/index.js";
import { executionConfig } from "../config.js";
import { OperationExecutorError } from "../errors.js";
import { contractStatus } from "../lifecycle.js";
import { isBinaryResponse, projectResponse } from "../projection.js";
import { attachedServiceError, errorFields } from "../service-error.js";
import { mediaTypeEssence } from "../transport.js";
import { responseWirePolicy } from "../wire.js";
import type { ExecutorParts, SendPlan } from "./parts.js";

const codes = executionConfig.codes;

interface ResponseTarget {
  readonly contract: LoadedOperationContract;
  readonly enums: ReadonlyMap<number, RequestEnum>;
  readonly status: number;
}

async function responseTarget(parts: ExecutorParts, plan: SendPlan, result: LifecycleResult): Promise<ResponseTarget | undefined> {
  const operation = plan.operation;
  if (result.contract) {
    const linked = await parts.resolver.load(parts.resolver.providerForPlane(result.contract.plane), result.contract.spotultraId);
    return { contract: result.contract, enums: linked.enums, status: result.response.status };
  }
  if (result.response_contract_status !== undefined) return { contract: operation.contract, enums: operation.enums, status: result.response_contract_status };
  if (result.pages_fetched !== undefined) return { contract: operation.contract, enums: operation.enums, status: contractStatus(operation, result.response.status) };
  return undefined;
}

async function sink(parts: ExecutorParts, plan: SendPlan, target: ResponseTarget, response: LifecycleResponse, context: InvocationContext, signal?: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
  if (plan.artifact?.mode !== "sink") throw new OperationExecutorError(codes.artifact_sink_required);
  if (!parts.input.artifacts) throw new OperationExecutorError(codes.artifact_store_unavailable);
  const declaration = target.contract.responseVariants.find((variant) => variant.status === target.status)?.privateArtifactOutput;
  const bytes = response.body instanceof Uint8Array ? response.body : "bytes" in response && response.bytes instanceof Uint8Array ? response.bytes : undefined;
  if (!bytes) throw new OperationExecutorError(codes.artifact_policy_refused);
  const mediaType = "media_type" in response && typeof response.media_type === "string" ? response.media_type : "";
  const allowed = responseWirePolicy(plan.operation.entry.wire_policy).response_media_types ?? declaration?.allowedMediaTypes;
  if (allowed && !allowed.some((type) => mediaTypeEssence(type) === mediaTypeEssence(mediaType))) throw new OperationExecutorError(codes.artifact_media_type_refused, { http_status: response.status, media_type: mediaType });
  if (declaration && bytes.byteLength > declaration.maximumBytes) throw new OperationExecutorError(codes.artifact_too_large, { http_status: response.status, bytes: bytes.byteLength, maximum_bytes: declaration.maximumBytes });
  const entry = plan.operation.entry;
  const filename = declaration?.logicalFilename ?? executionConfig.artifacts.default_logical_filename;
  return parts.input.artifacts.write({ bytes, filename, media_type: mediaType, operation_id: entry.id, contract_sha256: entry.contract_sha256 }, context, signal);
}

async function responseDocument(parts: ExecutorParts, plan: SendPlan, result: LifecycleResult, context: InvocationContext, signal?: AbortSignal): Promise<{ readonly document: Readonly<Record<string, unknown>>; readonly truncated: boolean }> {
  const target = await responseTarget(parts, plan, result);
  if (!target) return { document: {}, truncated: false };
  if (isBinaryResponse(target.contract, target.status)) return { document: { artifact: await sink(parts, plan, target, result.response, context, signal) }, truncated: false };
  const wirePolicy = plan.operation.entry.wire_policy;
  const response = projectResponse(parts.input, target.contract, result.response, target.enums, plan.policy, {
    status: target.status,
    ...(result.pages_fetched === undefined ? {} : { collection_complete: result.complete }),
    ...(wirePolicy ? { wire_policy: wirePolicy } : {}),
  });
  return { document: { response }, truncated: response.truncated === true };
}

function failedRequest(parts: ExecutorParts, failure: FailedRequest): Readonly<Record<string, unknown>> {
  if (failure.response) return attachedServiceError(failure.response, parts.input.limits);
  return failure.code === undefined ? {} : { code: failure.code };
}

function failureDocument(parts: ExecutorParts, result: LifecycleResult): Readonly<Record<string, unknown>> {
  if (result.failed_page) return { page_error: failedRequest(parts, result.failed_page) };
  if (result.failed_poll) return { poll_error: failedRequest(parts, result.failed_poll) };
  if (result.outcome !== "failed" || result.contract) return {};
  const fields = errorFields(result.response, parts.input.limits.json_max_depth);
  return Object.keys(fields).length ? { operation_error: fields } : {};
}

export async function finish(parts: ExecutorParts, plan: SendPlan, status: number, result: LifecycleResult, context: InvocationContext, signal?: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
  const { response, contract: _contract, tracking, failed_page: _failedPage, failed_poll: _failedPoll, ...lifecycle } = result;
  const entry = plan.operation.entry;
  const resume = tracking
    ? { resume_token: parts.resumes.issue({ provider: entry.provider, id: entry.reference_id, source_digest: entry.contract_sha256, variant_status: status, tracking, policy: plan.policy, linked: plan.linked }, context) }
    : {};
  const projected = await responseDocument(parts, plan, result, context, signal);
  return {
    plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256, http_status: response.status,
    ...lifecycle, ...resume, ...failureDocument(parts, result), ...projected.document,
    truncated: lifecycle.truncated === true || projected.truncated,
  };
}
