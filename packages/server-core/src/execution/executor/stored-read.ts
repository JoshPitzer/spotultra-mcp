import type { ResponseVariant } from "../../contracts/index.js";
import type { InvocationContext } from "../../ports/index.js";
import { isObject } from "../../shared/json.js";
import { responsesConfig } from "../../responses/config.js";
import { statusDiagnostic } from "../../responses/index.js";
import { itemsOf, withItems, type ResponseCollection } from "../collection.js";
import { requireOperationDigest } from "../compose.js";
import { OperationExecutorError } from "../errors.js";
import type { OperationResolver, ResolvedOperation } from "../resolve.js";
import type { SavedResultStore, StoredTicket } from "../state.js";
import { executorConfig } from "./config.js";
import { inline, type SavedBodyDependencies } from "./response-storage/saved.js";

export interface StoredReadDependencies extends SavedBodyDependencies {
  readonly results: Pick<SavedResultStore<StoredTicket>, "read">;
  readonly resolver: Pick<OperationResolver, "load">;
}

const codes = executorConfig.codes;
const refusals = responsesConfig.codes.refusals;
const args = executorConfig.arguments;

export function withoutContinuation(body: Readonly<Record<string, unknown>>, continuation: readonly string[]): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(body).filter(([name]) => !continuation.includes(name)));
}

export async function storedBody(parts: SavedBodyDependencies, ticket: StoredTicket, collection: ResponseCollection | undefined, continuation: readonly string[]): Promise<unknown> {
  const bodies: unknown[] = [];
  for (const file of ticket.files) {
    const body = await inline(parts, file);
    if (body === undefined) throw new OperationExecutorError(codes.api_response_invalid);
    bodies.push(body);
  }
  const first = bodies[0];
  if (!ticket.paged || collection === undefined || !isObject(first)) return first;
  return withItems(withoutContinuation(first, continuation), collection, bodies.flatMap((body) => itemsOf(body, collection) ?? []));
}

export async function saved(parts: Pick<StoredReadDependencies, "results" | "resolver">, handle: unknown, context: InvocationContext): Promise<{ readonly ticket: StoredTicket; readonly operation: ResolvedOperation; readonly variant: ResponseVariant }> {
  const ticket = typeof handle === "string" ? parts.results.read(handle, context) : undefined;
  if (ticket === undefined) throw new OperationExecutorError(codes.result_unknown);
  const operation = await parts.resolver.load(ticket.provider, ticket.id);
  requireOperationDigest({ [args.operation_sha256]: ticket.source_digest }, operation);
  const variant = operation.contract.responseVariants.find((candidate) => candidate.status === ticket.status);
  if (variant === undefined) throw new OperationExecutorError(refusals.response_contract_violation, { diagnostic: statusDiagnostic(ticket.status) });
  return { ticket, operation, variant };
}

export function continuationOf(variant: ResponseVariant): readonly string[] {
  return [variant.pagination?.continuationUriPath, variant.pagination?.continuationTokenPath].filter((path): path is string => path !== undefined);
}
