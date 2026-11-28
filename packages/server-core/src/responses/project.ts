import type { LoadedOperationContract } from "../contracts/index.js";
import type { ProjectedCandidate, ProjectionContext, ProjectionMatchMetadata, ProjectionRefusalCode, ProjectionResult, ProjectionRuntimeOptions } from "./types.js";
import { BudgetExhausted, credentialWithheld, deepFreeze, refused, shapeDiagnostic, statusDiagnostic, validProjectionLimits } from "./primitives.js";
import { NORMALIZED_MATCHES } from "./match-normalization.js";
import { hasLoaderProvenance, utf8Bytes } from "../contracts/index.js";
import { isRootBinary, projectRoot } from "./traversal.js";
import { isSingleCollection } from "./structure.js";
import { normalizeProjectionRequest } from "./request.js";
import { scanResponseMatch } from "./match-scan.js";
import { validateResponseDiscriminators } from "./discriminators.js";
import { responsesConfig } from "./config.js";
import { LOCATIONS, RESPONSE_PREFIX } from "../shared/addresses.js";

const { codes, diagnostics, projection } = responsesConfig;
const refusals = codes.refusals as Readonly<Record<keyof typeof codes.refusals, ProjectionRefusalCode>>;
const outcomes = codes.outcomes as { readonly [K in keyof typeof codes.outcomes]: Extract<ProjectionResult["outcome"], K> };
const incompleteCollection = codes.stop_reasons.collection_incomplete as NonNullable<ProjectionRuntimeOptions["matchIncompleteReason"]>;

export function projectOperationResponse(
  contract: LoadedOperationContract,
  rawResponse: unknown,
  request: unknown,
  runtime: ProjectionRuntimeOptions = {},
): ProjectionResult {

  if (!hasLoaderProvenance(contract)) {
    return refused(refusals.invalid_operation_contract);
  }
  const limits = runtime.limits;
  if (!validProjectionLimits(limits)) {return refused(refusals.invalid_projection_request);}
  const normalized = normalizeProjectionRequest(request, limits, runtime.storedResult === true);
  if (normalized === null) {
    return refused(refusals.invalid_projection_request);
  }
  const { maxItems, maxBytes } = normalized;
  const callerSelected = new Set<string>(normalized.select);

  const variant = contract.responseVariants.find((candidate) => candidate.status === runtime.status);
  if (variant === undefined) {
    return refused(refusals.response_contract_violation, statusDiagnostic(runtime.status));
  }
  const activeRoot = variant.root;
  const activePaths = variant.selectablePaths;
  const withheldPaths = variant.credentialMaterialWithheld ?? [];
  const withheld = new Set(withheldPaths);
  const nullableContainers = new Set((variant.nullableContainers ?? []).map((path) => `${RESPONSE_PREFIX}${path}`));

  let matchMetadataResult: ProjectionMatchMetadata | undefined;
  if (runtime.match !== undefined) {
    if (!NORMALIZED_MATCHES.has(runtime.match)) {return refused(refusals.invalid_projection_request);}
    try {
      const matched = scanResponseMatch(
        rawResponse,
        runtime.match,
        nullableContainers,
        runtime.matchCollectionComplete ?? true,
        runtime.matchIncompleteReason ?? incompleteCollection,
        limits,
        runtime.matchSlice,
      );
      if (matched.kind === "result") {return deepFreeze({ outcome: outcomes.no_content, data: null, truncated: [] as const, match: matched.metadata });}
      rawResponse = matched.rawResponse;
      matchMetadataResult = matched.metadata;
    } catch (error) {
      return refused(refusals.response_contract_violation, shapeDiagnostic(error, rawResponse));
    }
  }

  if (activeRoot === null) {
    if (callerSelected.size !== 0) {
      return refused(refusals.invalid_projection_request);
    }
    if (rawResponse !== null && rawResponse !== undefined) {
      return deepFreeze({ outcome: outcomes.body_set_aside, data: null, truncated: [] as const });
    }
    return deepFreeze({ outcome: outcomes.no_content, data: null, truncated: [] as const });
  }

  const root = activeRoot;
  if (isRootBinary(root)) {
    if (callerSelected.size !== 0) {
      return refused(refusals.invalid_projection_request);
    }
    return refused(refusals.binary_response_not_inline);
  }

  const trustedDefault = runtime.contractDefaultSelection === true && callerSelected.size === 0;

  if (callerSelected.size === 0 && withheldPaths.length === 0 && !trustedDefault) {
    return refused(refusals.invalid_projection_request);
  }

  for (const path of callerSelected) {
    if (!activePaths.includes(path)) {
      return refused(refusals.path_not_selectable);
    }
  }

  if (trustedDefault && activePaths.length === 0 && withheldPaths.length === 0) {
    return refused(refusals.no_selectable_response_paths, {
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
      return refused(refusals.response_contract_violation, shapeDiagnostic(error, rawResponse));
    }

    if (activePaths.length === 0 && withheldPaths.length > 0) {
      return deepFreeze({
        outcome: outcomes.credential_material_withheld,
        credentialMaterialWithheld: withheldPaths,
        truncated: [] as const,
      });
    }

    const visibleTruncated = Array.from(ctx.truncatedSeen).filter((path) => !credentialWithheld(path, withheld));
    const candidate = {
      outcome: outcomes.projected,
      data,
      truncated: visibleTruncated,
      ...(withheldPaths.length === 0 ? {} : { credentialMaterialWithheld: withheldPaths }),
      ...(matchMetadataResult === undefined ? {} : { match: matchMetadataResult }),
    };
    return { candidate, byteLength: utf8Bytes(JSON.stringify(runtime.frame === undefined ? candidate : runtime.frame(candidate))) };
  };

  const first = attempt(maxItems);
  if (first !== "over_budget" && !("candidate" in first)) {
    return first;
  }
  if (first !== "over_budget" && first.byteLength <= maxBytes) {
    return deepFreeze(first.candidate);
  }
  const overBytes = first === "over_budget" ? undefined : first.byteLength;
  const tooLarge = (): ProjectionResult => refused(refusals.projection_too_large, {
    constraint: overBytes === undefined ? diagnostics.too_large.budget_constraint : diagnostics.too_large.bytes_constraint,
    limit: maxBytes,
    ...(overBytes === undefined ? {} : { observed: overBytes }),
  });

  if (first !== "over_budget" && !isSingleCollection(first.candidate.data, limits.maxCollectionScanContainers)) {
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
