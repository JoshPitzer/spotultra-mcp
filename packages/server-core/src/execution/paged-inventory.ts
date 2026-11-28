import type { CollectionVisitor } from "./saved-json.js";
import type { LifecycleLimits } from "../lifecycle/index.js";
import type { ProjectionLimits } from "../responses/index.js";
import { responsesConfig } from "../responses/config.js";
import { validateResponseDiscriminators } from "../responses/discriminators.js";
import { shapeDiagnostic } from "../responses/primitives.js";
import { RESPONSE_PREFIX } from "../shared/addresses.js";
import { itemsOf, responseCollection, withItems, type ResponseCollection } from "./collection.js";
import { OperationExecutorError } from "./errors.js";
import type { ResponsePolicy } from "./projection.js";
import type { ResolvedOperation } from "./resolve.js";

export interface PagedInventory {
  readonly received: number;
  readonly status: number;
  readonly collection: ResponseCollection;
  preview(read: (visit: CollectionVisitor) => Promise<unknown>): Promise<unknown>;
}

export function pagedInventory(operation: ResolvedOperation, status: number, policy: ResponsePolicy, lifecycle: LifecycleLimits, limits: ProjectionLimits): PagedInventory | undefined {
  const variant = operation.contract.responseVariants.find((candidate) => candidate.status === status);
  if (!variant?.pagination || policy.match !== undefined || lifecycle.max_response_bytes !== undefined || lifecycle.max_items != null) return undefined;
  const collection = responseCollection(variant);
  if (!collection) return undefined;
  const nullable = new Set((variant.nullableContainers ?? []).map((path) => RESPONSE_PREFIX + path));
  let received = 0;
  return {
    status, collection, get received() { return received; },
    async preview(read) {
      const preview: unknown[] = [];
      let count = 0;
      const body = await read((metadata, records) => {
        if (variant.root && variant.discriminators?.length) {
          try {
            for (let start = 0; start < records.length; start += limits.workUnits) {
              const chunk = withItems(metadata, collection.members, records.slice(start, start + limits.workUnits));
              validateResponseDiscriminators(chunk, variant.root, variant.discriminators, operation.enums, nullable, limits);
            }
          } catch (error) {
            throw new OperationExecutorError(responsesConfig.codes.refusals.response_contract_violation, { diagnostic: shapeDiagnostic(error, metadata) });
          }
        }
        const remaining = Math.max(0, policy.maxItems + 1 - received - preview.length);
        for (let i = 0; i < Math.min(remaining, records.length); i++) preview.push(records[i]);
        count += records.length;
      });
      if (!itemsOf(body, collection)) return body;
      received += count;
      return withItems(body, collection.members, preview);
    },
  };
}
