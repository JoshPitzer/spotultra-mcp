import { contractsConfig } from "../contracts/config.js";
import type { OperationIdentityReference, ResponseLifecycle } from "../contracts/index.js";
import type { ResolvedOperation, OperationResolver } from "./resolve.js";
import { shared } from "../shared/config.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";

const codes = executionConfig.codes;
const separator = shared.paths.separator;

export function operationKey(owner: string, id: string): string {
  return owner + separator + id;
}

export async function linkedDigests(operation: ResolvedOperation, resolver: OperationResolver): Promise<Readonly<Record<string, string>>> {
  const references: OperationIdentityReference[] = [];
  if (operation.longRunning) references.push(operation.longRunning.status, operation.longRunning.result);
  if (operation.contract.concurrency) references.push(operation.contract.concurrency.read);
  for (const variant of operation.contract.responseVariants ?? []) {
    const lifecycle = variant.lifecycle as Extract<ResponseLifecycle, { readonly kind: "accepted_with_reconciliation_read" }>;
    if (lifecycle.kind === contractsConfig.grammar.lifecycle_kinds.accepted_with_reconciliation_read) references.push(...(lifecycle.reads ?? [lifecycle.read, ...(lifecycle.read.result ? [lifecycle.read.result] : [])]));
  }
  const result: Record<string, string> = {};
  for (const reference of references) {
    const provider = resolver.providerForPlane(reference.plane);
    const linked = await resolver.load(provider, reference.spotultraId);
    if (!shared.http.read_methods.includes(linked.contract.method)) throw new OperationExecutorError(codes.linked_read_invalid);
    result[operationKey(provider, reference.spotultraId)] = linked.entry.contract_sha256;
  }
  return Object.freeze(result);
}

export async function verifyLinkedDigests(expected: Readonly<Record<string, string>>, resolver: OperationResolver): Promise<void> {
  for (const [key, digest] of Object.entries(expected)) {
    const split = key.lastIndexOf(separator);
    const linked = await resolver.load(key.slice(0, split), key.slice(split + separator.length));
    if (linked.entry.contract_sha256 !== digest) throw new OperationExecutorError(shared.codes.linked_contract_changed);
  }
}
