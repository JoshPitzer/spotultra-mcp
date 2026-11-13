import { shared } from "../shared/config.js";
import { executionConfig } from "./config.js";
import { resolveRequestSlots, type RequestWirePolicy } from "../requests/index.js";
import type { OperationExecutorInput } from "../ports/index.js";
import type { ResolvedOperation } from "./resolve.js";
import { downloadDeclarations } from "./download-policy.js";
import { object, OperationExecutorError } from "./errors.js";

export async function operationForm(input: OperationExecutorInput, operation: ResolvedOperation): Promise<Readonly<Record<string, unknown>>> {
  const path = [shared.corpus.dataset_directory, operation.entry.id, shared.corpus.documents.value_directory].join(shared.paths.separator);
  const instructions: unknown = JSON.parse(await input.catalog.readText(path, input.limits.value_directory_max_bytes));
  if (!object(instructions) || instructions.plane !== operation.entry.plane || instructions.spotultra_id !== operation.entry.reference_id || !Array.isArray(instructions.members)) throw new OperationExecutorError(executionConfig.codes.value_directory_invalid);
  const fixed = operation.entry.fixed_query ?? {};
  const slots = resolveRequestSlots(operation.contract, operation.enums, operation.contract.sourceDocument, operation.entry.wire_policy as RequestWirePolicy | undefined).map((slot) => {
    const fixedValue = slot.location === "query" && Object.hasOwn(fixed, slot.name) ? fixed[slot.name] : undefined;
    return fixedValue === undefined ? slot : { ...slot, server_owned: true, descriptor: { ...slot.descriptor, fixedValue } };
  });
  return {
    schema_version: shared.contract.schema_version, plane: operation.entry.provider, id: operation.entry.reference_id, operation: operation.contract.operation,
    operation_sha256: operation.entry.contract_sha256, method: operation.contract.method, effect: operation.entry.effect,
    execution_identity: operation.contract.executionIdentity, slots,
    selectable_response_paths: operation.contract.selectablePaths,
    response_variants: operation.contract.responseVariants.map((variant) => ({ status: variant.status, lifecycle: variant.lifecycle, selectable_paths: variant.selectablePaths, headers: variant.headers ?? [] })),
    file_downloads: downloadDeclarations(operation), instructions: instructions.members,
    ...(operation.entry.wire_policy ? { wire_policy: operation.entry.wire_policy } : {}),
    response_limits: input.limits.projection,
  };
}
