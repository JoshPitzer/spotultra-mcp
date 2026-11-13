import { multipartBody, multipartContentType, type ComposedOperationRequest } from "../requests/index.js";
import type { InvocationContext } from "../ports/index.js";
import type { OperationExecutorInput } from "../ports/index.js";
import { BODY_PREFIX } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";
import { digestHex, randomHex } from "../shared/digest.js";
import { object, OperationExecutorError } from "./errors.js";
import { isBinaryResponse } from "./projection.js";
import type { ResolvedOperation } from "./resolve.js";

const codes = executionConfig.codes;
const artifacts = executionConfig.artifacts;
const http = shared.http;
const unsafeFilename = pattern(artifacts.unsafe_filename);
const lineBreak = pattern(shared.patterns.line_break);
const replacedHeaders = [http.headers.content_type, http.headers.content_length];

export type ArtifactBinding =
  | { readonly mode: "sink" }
  | { readonly mode: "source"; readonly binding: string; readonly sha256: string; readonly bytes: number; readonly filename: string; readonly media_type: string };

export interface ArtifactComposition {
  readonly request: ComposedOperationRequest;
  readonly binding?: ArtifactBinding;
  readonly display?: Readonly<Record<string, unknown>>;
}

function outputVariants(operation: ResolvedOperation) {
  return operation.contract.responseVariants.filter((variant) => variant.privateArtifactOutput || isBinaryResponse(operation.contract, variant.status));
}

export function producesArtifact(operation: ResolvedOperation): boolean {
  return outputVariants(operation).length > 0;
}

export function artifactDeclarations(operation: ResolvedOperation): Readonly<Record<string, unknown>> {
  const input = operation.contract.body?.privateMultipartFile;
  const outputs = outputVariants(operation).map((variant) => ({ status: variant.status, ...(variant.privateArtifactOutput ?? { logicalFilename: artifacts.default_logical_filename }) }));
  return { ...(input ? { input } : {}), ...(outputs.length ? { outputs } : {}) };
}

function requireSink(operation: ResolvedOperation): void {
  if (producesArtifact(operation)) throw new OperationExecutorError(codes.artifact_sink_required);
}

export function sinkArtifact(input: OperationExecutorInput, operation: ResolvedOperation, artifact: unknown): ArtifactBinding | undefined {
  if (artifact === undefined) { requireSink(operation); return undefined; }
  if (!object(artifact) || artifact.mode !== "sink" || Object.keys(artifact).length !== 1) throw new OperationExecutorError(codes.invalid_input);
  if (!input.artifacts) throw new OperationExecutorError(codes.artifact_store_unavailable);
  if (!producesArtifact(operation)) throw new OperationExecutorError(codes.artifact_policy_refused);
  return { mode: "sink" };
}

export async function composeArtifact(input: OperationExecutorInput, operation: ResolvedOperation, request: ComposedOperationRequest, artifact: unknown, context: InvocationContext, signal?: AbortSignal): Promise<ArtifactComposition> {
  if (artifact === undefined) { requireSink(operation); return { request }; }
  if (!object(artifact)) throw new OperationExecutorError(codes.invalid_input);
  const { mode, binding, ...extra } = artifact;
  if (!["source", "sink"].includes(String(mode)) || Object.keys(extra).length) throw new OperationExecutorError(codes.invalid_input);
  if (!input.artifacts) throw new OperationExecutorError(codes.artifact_store_unavailable);
  if (mode === "sink") {
    if ("binding" in artifact || !producesArtifact(operation)) throw new OperationExecutorError(codes.artifact_policy_refused);
    return { request, binding: { mode: "sink" }, display: { mode: "sink", ...artifactDeclarations(operation) } };
  }
  if (typeof binding !== "string" || !binding) throw new OperationExecutorError(codes.invalid_input);
  const declaration = operation.contract.body?.privateMultipartFile;
  if (!declaration || request.display.body === null || !object(request.display.body) || Object.keys(request.display.body).length) throw new OperationExecutorError(codes.artifact_policy_refused);
  if (Object.keys(request.bound_values).some((key) => key.startsWith(BODY_PREFIX))) throw new OperationExecutorError(codes.artifact_policy_refused);
  const source = await input.artifacts.read(binding, context, signal);
  if (source.bytes.byteLength > declaration.maximumBytes || !declaration.allowedMediaTypes.includes(source.media_type)
    || !declaration.allowedFilenames.includes(source.filename) && !declaration.allowedExtensions.some((extension) => source.filename.endsWith(extension))) throw new OperationExecutorError(codes.artifact_source_refused);
  const digest = digestHex(source.bytes);
  if (digest !== source.sha256 || unsafeFilename.test(source.filename) || lineBreak.test(source.media_type)) throw new OperationExecutorError(codes.artifact_source_refused);
  const boundary = randomHex(artifacts.boundary_random_bytes);
  const body = multipartBody(boundary, declaration.fieldName, source.filename, source.media_type, source.bytes);
  if (body.byteLength > input.limits.request_max_bytes) { body.fill(0); throw new OperationExecutorError(codes.request_too_large); }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) if (!replacedHeaders.includes(name.toLowerCase())) headers[name] = value;
  headers[http.outgoing_headers.content_type] = multipartContentType(boundary);
  headers[http.outgoing_headers.content_length] = String(body.byteLength);
  const metadata = { mode: "source", binding: source.binding, sha256: digest, bytes: source.bytes.byteLength, filename: source.filename, media_type: source.media_type } as const;
  return { request: { ...request, headers, body, display: { ...request.display, headers, body: { artifact: metadata, inline: false } } }, binding: metadata, display: metadata };
}

export async function revalidateArtifact(input: OperationExecutorInput, binding: ArtifactBinding | undefined, context: InvocationContext, signal?: AbortSignal): Promise<void> {
  if (!binding || binding.mode === "sink") return;
  if (!input.artifacts) throw new OperationExecutorError(codes.artifact_store_unavailable);
  const source = await input.artifacts.read(binding.binding, context, signal);
  if (source.sha256 !== binding.sha256 || source.bytes.byteLength !== binding.bytes || source.filename !== binding.filename || source.media_type !== binding.media_type || digestHex(source.bytes) !== binding.sha256) throw new OperationExecutorError(shared.codes.artifact_source_changed);
}
