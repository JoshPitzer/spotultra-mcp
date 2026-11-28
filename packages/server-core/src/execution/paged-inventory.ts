import type { LifecycleLimits, LifecycleResponse } from "../lifecycle/index.js";
import type { ProjectionLimits } from "../responses/index.js";
import { responsesConfig } from "../responses/config.js";
import { validateResponseDiscriminators } from "../responses/discriminators.js";
import { shapeDiagnostic } from "../responses/primitives.js";
import { RESPONSE_PREFIX } from "../shared/addresses.js";
import { itemsOf, responseCollection, withItems } from "./collection.js";
import { OperationExecutorError } from "./errors.js";
import type { ResponsePolicy } from "./projection.js";
import type { ResolvedOperation } from "./resolve.js";

export interface PagedInventory {
  readonly received: number;
  readonly status: number;
  preview(response: LifecycleResponse): LifecycleResponse;
}

export function pagedInventory(operation: ResolvedOperation, status: number, policy: ResponsePolicy, lifecycle: LifecycleLimits, limits: ProjectionLimits): PagedInventory | undefined {
  const variant = operation.contract.responseVariants.find((candidate) => candidate.status === status);
  if (!variant?.pagination || policy.match !== undefined || lifecycle.max_response_bytes !== undefined || lifecycle.max_items != null) return undefined;
  const collection = responseCollection(variant);
  if (!collection) return undefined;
  const nullable = new Set((variant.nullableContainers ?? []).map((path) => RESPONSE_PREFIX + path));
  let received = 0;
  return {
    status, get received() { return received; },
    preview(response) {
      const records = itemsOf(response.body, collection);
      if (!records) return response;
      if (variant.root && variant.discriminators?.length) {
        try {
          for (let start = 0; start < records.length; start += limits.workUnits) {
            const chunk = withItems(response.body, collection.members, records.slice(start, start + limits.workUnits));
            validateResponseDiscriminators(chunk, variant.root, variant.discriminators, operation.enums, nullable, limits);
          }
        } catch (error) {
          throw new OperationExecutorError(responsesConfig.codes.refusals.response_contract_violation, { diagnostic: shapeDiagnostic(error, response.body) });
        }
      }
      const remaining = Math.max(0, policy.maxItems + 1 - received);
      received += records.length;
      return { ...response, body: withItems(response.body, collection.members, records.slice(0, remaining)) };
    },
  };
}
