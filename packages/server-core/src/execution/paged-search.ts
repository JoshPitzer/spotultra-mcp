import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import type { PageSearch } from "../lifecycle/index.js";
import type { ProjectionLimits } from "../responses/index.js";
import { normalizeResponseMatch } from "../responses/index.js";
import { responsesConfig } from "../responses/config.js";
import { scanMatchItems } from "../responses/match-scan.js";
import { shapeDiagnostic } from "../responses/diagnostics.js";
import { RESPONSE_PREFIX } from "../shared/addresses.js";
import { active, OperationExecutorError } from "./errors.js";
import type { ResolvedOperation } from "./resolve.js";

export function pagedSearch(operation: ResolvedOperation, status: number, requested: unknown, limits: ProjectionLimits, signal?: AbortSignal): PageSearch | undefined {
  const variant = operation.contract.responseVariants.find((candidate) => candidate.status === status);
  if (!variant?.pagination || requested === undefined) return undefined;
  const match = normalizeResponseMatch(operation.contract, requested, operation.enums, limits);
  const { refusals, stop_reasons: stops } = responsesConfig.codes;
  if ("refused" in match) throw new OperationExecutorError(refusals.invalid_projection_request, { reason: match.refused });
  const nullable = new Set((variant.nullableContainers ?? []).map((path) => RESPONSE_PREFIX + path));
  const matches: unknown[] = [];
  let scanned = 0;
  let received = 0;
  return {
    matches, get scanned() { return scanned; }, get received() { return received; },
    async visit(items) {
      received += items.length;
      let offset = 0;
      for (;;) {
        active(signal);
        let slice;
        try {
          slice = scanMatchItems(items, match, nullable, limits, offset, true, (item) => {
            matches.push(item);
            return matches.length > 1;
          });
        } catch (error) {
          throw new OperationExecutorError(refusals.response_contract_violation, { diagnostic: shapeDiagnostic(error, items) });
        }
        scanned += slice.offset - offset;
        offset = slice.offset;
        if (slice.reason === stops.second_match) return slice.reason;
        if (slice.reason === stops.end_of_collection) return undefined;
        await yieldToEventLoop();
      }
    },
  };
}
