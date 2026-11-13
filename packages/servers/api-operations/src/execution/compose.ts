import { composeRequest, type ComposedOperationRequest, type RequestWirePolicy } from "../requests/index.js";
import type { OperationExecutorInput } from "../ports/index.js";
import type { InvocationContext } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { composeArtifact } from "./artifacts.js";
import { executionConfig } from "./config.js";
import { linkedDigests } from "./links.js";
import { object, OperationExecutorError } from "./errors.js";
import { responsePolicy } from "./projection.js";
import type { OperationResolver, ResolvedOperation } from "./resolve.js";
import type { ComposedTicket } from "./state.js";

const codes = executionConfig.codes;
const operationId = pattern(executionConfig.addresses.operation_id);

export function operationIdentity(request: Record<string, unknown>, settings: OperationExecutorInput): { readonly provider: string; readonly id: string } {
  if (typeof request.plane !== "string" || !Object.hasOwn(settings.providers, request.plane) || typeof request.id !== "string" || !operationId.test(request.id)) throw new OperationExecutorError(codes.invalid_input);
  return { provider: request.plane, id: request.id };
}

export function requireOperationDigest(request: Record<string, unknown>, operation: ResolvedOperation): void {
  if (request.operation_sha256 !== undefined && request.operation_sha256 !== operation.entry.contract_sha256) throw new OperationExecutorError(codes.contract_changed);
}

export function composeResolved(input: OperationExecutorInput, operation: ResolvedOperation, values: unknown): ComposedOperationRequest {
  return composeRequest({
    contract: operation.contract, raw: operation.contract.sourceDocument, values, enums: operation.enums, limits: input.limits.requests,
    ...(input.bindings ? { bindings: input.bindings } : {}),
    ...(operation.entry.fixed_query ? { fixed_query: operation.entry.fixed_query } : {}),
    ...(operation.entry.wire_policy ? { wire_policy: operation.entry.wire_policy as RequestWirePolicy } : {}),
  });
}

export async function composeOperation(input: OperationExecutorInput, resolver: OperationResolver, request: Record<string, unknown>, context: InvocationContext, signal?: AbortSignal, admit?: (operation: ResolvedOperation) => void): Promise<ComposedTicket> {
  const identity = operationIdentity(request, input);
  const operation = await resolver.load(identity.provider, identity.id);
  requireOperationDigest(request, operation);
  if (!object(request.values)) throw new OperationExecutorError(codes.invalid_input);
  const policy = responsePolicy(request, input);
  admit?.(operation);
  const composed = composeResolved(input, operation, request.values);
  const artifact = await composeArtifact(input, operation, composed, request.artifact, context, signal);
  const linked = await linkedDigests(operation, resolver);
  return { operation, request: artifact.request, policy, linked, ...(artifact.binding ? { artifact: artifact.binding } : {}) };
}

export function compositionDocument(ticket: ComposedTicket, digest: string, ttl: number): Readonly<Record<string, unknown>> {
  return {
    schema_version: shared.contract.schema_version, plane: ticket.operation.entry.provider, id: ticket.operation.entry.reference_id,
    operation_sha256: ticket.operation.entry.contract_sha256, digest, expires_in_ms: ttl,
    request: ticket.request.display, execution_identity: ticket.operation.contract.executionIdentity,
    effect: ticket.operation.entry.effect, response_policy: ticket.policy,
    linked_contracts: ticket.linked,
    ...(ticket.operation.contract.concurrency ? { server_managed_concurrency: ticket.operation.contract.concurrency } : {}),
    ...(ticket.artifact ? { artifact: ticket.artifact } : {}),
  };
}
