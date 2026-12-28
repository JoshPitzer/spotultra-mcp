import type { LoadedOperationContract } from "../contracts/index.js";
import type { ProjectionAttempt } from "./budget-search.js";
import type { OpenObjects, ProjectionContext, ProjectionMatchMetadata, ProjectionRefusalCode, ProjectionResult, ProjectionRuntimeOptions } from "./types.js";
import { BudgetExhausted } from "./errors.js";
import { credentialWithheld } from "./selection.js";
import { deepFreeze } from "./json.js";
import { refused, shapeDiagnostic, statusDiagnostic } from "./diagnostics.js";
import { UNLIMITED, validProjectionLimits } from "./budget.js";
import { utf8Bytes } from "../contracts/index.js";
import { isRootBinary, projectRoot } from "./traversal.js";
import { searchProjectionBudget } from "./budget-search.js";
import { isSingleCollection, largestArrayLength } from "./structure.js";
import { everyOpenObject, holdsOpenObject, leaveOutLargest, noOpenObject } from "./open-objects.js";
import { normalizeProjectionRequest } from "./request.js";
import { scanResponseMatch } from "./match-scan.js";
import { validateResponseDiscriminators } from "./discriminators.js";
import { responsesConfig } from "./config.js";
import { LOCATIONS, RESPONSE_PREFIX } from "../shared/addresses.js";

const { codes, diagnostics } = responsesConfig;
const refusals = codes.refusals as Readonly<Record<keyof typeof codes.refusals, ProjectionRefusalCode>>;
const outcomes = codes.outcomes as { readonly [K in keyof typeof codes.outcomes]: Extract<ProjectionResult["outcome"], K> };
const incompleteCollection = codes.stop_reasons.collection_incomplete as NonNullable<ProjectionRuntimeOptions["matchIncompleteReason"]>;

function tooLarge(limit: number, overBytes?: number): ProjectionResult {
  return refused(refusals.projection_too_large, {
    constraint: overBytes === undefined ? diagnostics.too_large.budget_constraint : diagnostics.too_large.bytes_constraint,
    limit,
    ...(overBytes === undefined ? {} : { observed: overBytes }),
  });
}

function wholeBody(data: unknown, maxBytes: number, runtime: ProjectionRuntimeOptions): ProjectionResult {
  const candidate = { outcome: outcomes.projected, data, truncated: [] };
  const bytes = maxBytes === UNLIMITED ? 0 : utf8Bytes(JSON.stringify(runtime.frame === undefined ? candidate : runtime.frame(candidate)));
  return bytes > maxBytes ? tooLarge(maxBytes, bytes) : deepFreeze(candidate);
}

export function projectOperationResponse(
  contract: LoadedOperationContract,
  rawResponse: unknown,
  request: unknown,
  runtime: ProjectionRuntimeOptions = {},
): ProjectionResult {
  const limits = runtime.limits;
  if (!validProjectionLimits(limits)) {return refused(refusals.invalid_projection_request);}
  const normalized = normalizeProjectionRequest(request, limits);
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
    if (rawResponse !== null) {
      return deepFreeze({ outcome: outcomes.body_set_aside, data: null, truncated: [] as const });
    }
    return deepFreeze({ outcome: outcomes.no_content, data: null, truncated: [] as const });
  }

  const root = activeRoot;
  if (isRootBinary(root)) {
    if (callerSelected.size !== 0) {
      return refused(refusals.invalid_projection_request);
    }
    return wholeBody(rawResponse, maxBytes, runtime);
  }

  const trustedDefault = callerSelected.size === 0;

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
  const enums = runtime.enums ?? new Map();
  let branchTypes: ProjectionContext["branchTypes"] = new WeakMap();
  if (variant.discriminators !== undefined) {
    try {
      branchTypes = validateResponseDiscriminators(rawResponse, root, variant.discriminators, enums, nullableContainers);
    } catch (error) {
      return refused(refusals.response_contract_violation, shapeDiagnostic(error, rawResponse));
    }
  }

  const attempt = (itemLimit: number, openObjects: OpenObjects): ProjectionAttempt => {
    const ctx: ProjectionContext = {
      selected,
      withheld,
      nullableContainers,
      maxItems: itemLimit,
      maxBytes,
      truncatedSeen: new Set<string>(),
      openObjects,
      budget: { scalarBytes: 0 },
      enums,
      branchTypes,
    };
    let data: unknown;
    try {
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
    const byteLength = maxBytes === UNLIMITED ? 0 : utf8Bytes(JSON.stringify(runtime.frame === undefined ? candidate : runtime.frame(candidate)));
    return { candidate, byteLength };
  };

  const fits = (outcome: ProjectionAttempt): boolean => outcome !== "over_budget" && (!("candidate" in outcome) || outcome.byteLength <= maxBytes);
  const whole = attempt(maxItems, everyOpenObject());
  const without = noOpenObject();
  const bare = fits(whole) || !holdsOpenObject(root) ? whole : attempt(maxItems, without);
  const shown = bare !== whole && fits(bare) ? leaveOutLargest(without, (openObjects) => attempt(maxItems, openObjects), fits) ?? bare : bare;

  return searchProjectionBudget(
    maxItems,
    maxBytes,
    (itemLimit) => itemLimit === maxItems ? shown : attempt(itemLimit, noOpenObject()),
    (candidate) => isSingleCollection(candidate.data, limits.maxCollectionScanContainers),
    (overBytes) => tooLarge(maxBytes, overBytes),
    () => largestArrayLength(rawResponse),
  );
}
