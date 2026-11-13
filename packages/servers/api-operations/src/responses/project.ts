import type { LoadedOperationContract } from "../contracts/index.js";
import type { ProjectedCandidate, ProjectionContext, ProjectionMatchMetadata, ProjectionResult, ProjectionRuntimeOptions } from "./types.js";
import { BudgetExhausted, ContractViolation, credentialWithheld, deepFreeze, jsonShape, refused, validProjectionLimits } from "./primitives.js";
import { NORMALIZED_MATCHES } from "./match-normalization.js";
import { hasLoaderProvenance, utf8Bytes } from "../contracts/index.js";
import { isRootBinary, projectRoot } from "./traversal.js";
import { isSingleCollection } from "./structure.js";
import { normalizeProjectionRequest } from "./request.js";
import { scanResponseMatch } from "./match-scan.js";
import { validateResponseDiscriminators } from "./discriminators.js";
import { responsesConfig } from "./config.js";
import { LOCATIONS, RESPONSE_PREFIX } from "../shared/addresses.js";

const { diagnostics, projection } = responsesConfig;

export function projectOperationResponse(
  contract: LoadedOperationContract,
  rawResponse: unknown,
  request: unknown,
  runtime: ProjectionRuntimeOptions = {},
): ProjectionResult {

  if (!hasLoaderProvenance(contract)) {
    return refused("invalid_operation_contract");
  }
  const limits = runtime.limits;
  if (!validProjectionLimits(limits)) {return refused("invalid_projection_request");}
  const normalized = normalizeProjectionRequest(request, limits, runtime.storedResult === true);
  if (normalized === null) {
    return refused("invalid_projection_request");
  }
  const { maxItems, maxBytes } = normalized;
  const callerSelected = new Set<string>(normalized.select);

  const variant = contract.responseVariants.find((candidate) => candidate.status === runtime.status);
  if (variant === undefined) {
    return refused("response_contract_violation");
  }
  const activeRoot = variant.root;
  const activePaths = variant.selectablePaths;
  const withheldPaths = variant.credentialMaterialWithheld ?? [];
  const withheld = new Set(withheldPaths);
  const nullableContainers = new Set((variant.nullableContainers ?? []).map((path) => `${RESPONSE_PREFIX}${path}`));

  let matchMetadataResult: ProjectionMatchMetadata | undefined;
  if (runtime.match !== undefined) {
    if (!NORMALIZED_MATCHES.has(runtime.match)) {return refused("invalid_projection_request");}
    try {
      const matched = scanResponseMatch(
        rawResponse,
        runtime.match,
        nullableContainers,
        runtime.matchCollectionComplete ?? true,
        runtime.matchIncompleteReason ?? "projection_work_limit",
        limits,
      );
      if (matched.kind === "result") {return deepFreeze({ outcome: "no_content" as const, data: null, truncated: [] as const, match: matched.metadata });}
      rawResponse = matched.rawResponse;
      matchMetadataResult = matched.metadata;
    } catch {
      return refused("response_contract_violation");
    }
  }

  if (activeRoot === null) {
    if (callerSelected.size !== 0) {
      return refused("invalid_projection_request");
    }
    if (rawResponse !== null && rawResponse !== undefined) {
      return refused("response_contract_violation");
    }
    return deepFreeze({ outcome: "no_content" as const, data: null, truncated: [] as const });
  }

  const root = activeRoot;
  if (isRootBinary(root)) {
    if (callerSelected.size !== 0) {
      return refused("invalid_projection_request");
    }
    return refused("binary_response_not_inline");
  }

  const trustedDefault = runtime.contractDefaultSelection === true && callerSelected.size === 0;

  if (callerSelected.size === 0 && withheldPaths.length === 0 && !trustedDefault) {
    return refused("invalid_projection_request");
  }

  for (const path of callerSelected) {
    if (!activePaths.includes(path)) {
      return refused("path_not_selectable");
    }
  }

  if (trustedDefault && activePaths.length === 0 && withheldPaths.length === 0) {
    return refused("no_selectable_response_paths", {
      path: LOCATIONS.response,
      constraint: diagnostics.no_selectable_paths.constraint,
      expected: diagnostics.no_selectable_paths.expected,
      actual: diagnostics.no_selectable_paths.actual,
    });
  }

  const selected = new Set<string>([...(trustedDefault ? activePaths : callerSelected), ...withheldPaths]);

  const attempt = (itemLimit: number): ProjectionResult | { readonly candidate: ProjectedCandidate; readonly byteLength: number } | "over_budget" => {
    const ctx: ProjectionContext = {
      limits,
      selected,
      withheld,
      nullableContainers,
      maxItems: itemLimit,
      maxBytes,
      truncatedSeen: new Set<string>(),
      budget: { workUnits: runtime.storedResult ? limits.storedWorkUnits : limits.workUnits, scalarBytes: 0 },
      enums: runtime.enums ?? new Map(),
      discriminatedScalars: new WeakMap(),
    };
    let data: unknown;
    try {
      if (variant?.discriminators !== undefined) {
        ctx.discriminatedScalars = validateResponseDiscriminators(
          rawResponse,
          root,
          variant.discriminators,
          ctx.enums,
          nullableContainers,
          limits,
        );
      }
      data = projectRoot(root, rawResponse, ctx);
    } catch (error) {
      if (error instanceof BudgetExhausted) {
        return "over_budget";
      }
      return refused("response_contract_violation", {
        ...(error instanceof ContractViolation && error.path !== undefined ? { path: error.path } : {}),
        ...(error instanceof ContractViolation
          && error.declaredPath !== undefined
          && error.declaredPath !== error.path
          ? { declared_path: error.declaredPath }
          : {}),
        constraint: diagnostics.shape_mismatch.constraint,
        expected: diagnostics.shape_mismatch.expected,
        actual: error instanceof ContractViolation ? diagnostics.shape_mismatch.actual : jsonShape(rawResponse),
      });
    }

    if (activePaths.length === 0 && withheldPaths.length > 0) {
      return deepFreeze({
        outcome: "credential_material_withheld" as const,
        credentialMaterialWithheld: withheldPaths,
        truncated: [] as const,
      });
    }

    const visibleTruncated = Array.from(ctx.truncatedSeen).filter((path) => !credentialWithheld(path, withheld));
    const candidate = {
      outcome: "projected" as const,
      data,
      truncated: visibleTruncated,
      ...(withheldPaths.length === 0 ? {} : { credentialMaterialWithheld: withheldPaths }),
      ...(matchMetadataResult === undefined ? {} : { match: matchMetadataResult }),
    };
    return { candidate, byteLength: utf8Bytes(JSON.stringify(candidate)) };
  };

  const first = attempt(maxItems);
  if (first !== "over_budget" && !("candidate" in first)) {
    return first;
  }
  if (first !== "over_budget" && first.byteLength <= maxBytes) {
    return deepFreeze(first.candidate);
  }
  const overBytes = first === "over_budget" ? undefined : first.byteLength;
  const tooLarge = (): ProjectionResult => refused("projection_too_large", {
    constraint: overBytes === undefined ? diagnostics.too_large.budget_constraint : diagnostics.too_large.bytes_constraint,
    limit: maxBytes,
    ...(overBytes === undefined ? {} : { observed: overBytes }),
  });

  if (!trustedDefault || (first !== "over_budget" && !isSingleCollection(first.candidate.data, limits.maxCollectionScanContainers))) {
    return tooLarge();
  }

  let low = 0;
  let high = maxItems - 1;
  let best: ProjectedCandidate | null = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / projection.item_limit_search_divisor);
    const outcome = attempt(middle);
    if (outcome !== "over_budget" && !("candidate" in outcome)) {
      return outcome;
    }
    const fits = outcome !== "over_budget" && outcome.byteLength <= maxBytes && isSingleCollection(outcome.candidate.data, limits.maxCollectionScanContainers);
    if (fits) {
      best = (outcome as { candidate: ProjectedCandidate }).candidate;
      low = middle + 1;
      continue;
    }
    high = middle - 1;
  }
  return best === null ? tooLarge() : deepFreeze(best);
}
