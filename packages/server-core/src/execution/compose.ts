import { encodedTexts } from "./encoding.js";
import { composeRequest, deprecatedInputs, type BodyFile, type ComposedOperationRequest, type DeprecatedInput } from "../requests/index.js";
import type { OperationExecutorInput } from "../ports/index.js";
import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";
import { withFiles } from "./content.js";
import { linkedDigests } from "./links.js";
import { admitsOrigin } from "./origins.js";
import { object, OperationExecutorError } from "./errors.js";
import { responsePolicy, selectedPaths } from "./projection.js";
import type { OperationResolver, ResolvedOperation } from "./resolve.js";
import type { ComposedTicket } from "./state.js";

const codes = executionConfig.codes;
const args = executionConfig.arguments;
const operationId = pattern(executionConfig.addresses.operation_id);

export function operationIdentity(request: Record<string, unknown>, settings: OperationExecutorInput): { readonly provider: string; readonly id: string } {
  const plane = request[args.plane];
  const id = request[args.id];
  if (typeof plane !== "string" || !Object.hasOwn(settings.providers, plane) || typeof id !== "string" || !operationId.test(id)) throw new OperationExecutorError(codes.invalid_input);
  return { provider: plane, id };
}

export function requireOperationDigest(request: Record<string, unknown>, operation: ResolvedOperation): void {
  if (request[args.operation_sha256] !== undefined && request[args.operation_sha256] !== operation.entry.contract_sha256) throw new OperationExecutorError(codes.contract_changed);
}

export function composeResolved(input: OperationExecutorInput, operation: ResolvedOperation, values: unknown, shownAs?: ReadonlyMap<string, Readonly<Record<string, unknown>>>, reviewKey?: string, held?: ReadonlyMap<string, BodyFile>): ComposedOperationRequest {
  const refused = input.refusals?.(operation.entry.id, values);
  if (refused !== undefined) throw new OperationExecutorError(codes.value_refused_by_service, refused);
  const misplaced = input.misplaced?.(operation.entry.id, operation.contract, values);
  if (misplaced !== undefined) throw new OperationExecutorError(codes.input_misplaced, misplaced);
  const encoded = encodedTexts(input.encodings?.(operation.entry.id), values);
  const shown = encoded.size === 0 ? shownAs : new Map([...encoded, ...shownAs ?? []]);
  let last: { readonly file: BodyFile; readonly text: string | undefined } | undefined;
  const text = (file: BodyFile): string | undefined => {
    if (last?.file !== file) last = { file, text: input.spool?.text(file) };
    return last.text;
  };
  const standIns = new Map([...held ?? []].flatMap(([token, file]) => file.characters === undefined ? [] : [[token, { characters: file.characters, placeholders: file.placeholders ?? 0, sha256: file.sha256, text: () => text(file) }] as const]));
  const composed = composeRequest({
    contract: operation.contract, raw: operation.contract.sourceDocument, values, enums: operation.enums, limits: input.limits.requests,
    ...(shown === undefined ? {} : { shown_as: shown }),
    ...(standIns.size === 0 ? {} : { stand_ins: standIns }),
    ...(reviewKey === undefined ? {} : { review_key: reviewKey }),
    ...(input.bindings ? { bindings: input.bindings } : {}),
    ...(operation.entry.fixed_query ? { fixed_query: operation.entry.fixed_query } : {}),
  });
  if (!admitsOrigin(operation.provider, new URL(composed.url).origin)) throw new OperationExecutorError(codes.endpoint_refused);
  return composed;
}

export async function composeOperation(input: OperationExecutorInput, resolver: OperationResolver, request: Record<string, unknown>, admit?: (operation: ResolvedOperation) => void, shownAs?: ReadonlyMap<string, Readonly<Record<string, unknown>>>, held?: ReadonlyMap<string, BodyFile>, reviewKey?: string): Promise<ComposedTicket> {
  const identity = operationIdentity(request, input);
  const operation = await resolver.load(identity.provider, identity.id);
  requireOperationDigest(request, operation);
  const values = request[args.values];
  if (!object(values)) throw new OperationExecutorError(codes.invalid_input);
  const stated = responsePolicy(request, input);
  const policy = { ...stated, select: selectedPaths(operation.contract, stated.select) };
  admit?.(operation);
  const composed = withFiles(composeResolved(input, operation, values, shownAs, reviewKey, held), held);
  const linked = await linkedDigests(operation, resolver);
  return { operation, request: composed, policy, linked };
}

export function deprecatedNotice(ticket: { readonly request: ComposedOperationRequest }): { readonly deprecated_inputs?: readonly DeprecatedInput[] } {
  const sent = deprecatedInputs(ticket.request.slots, ticket.request.bound_values);
  return sent.length === 0 ? {} : { deprecated_inputs: sent };
}
