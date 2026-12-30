import type { ContractValidationContext } from "../validation/options.js";
import { discriminatedPaths, loadDiscriminators, validateDiscriminatedMembers, validateDiscriminatorDescriptors } from "../controls/discriminators.js";
import { loadNullableContainers } from "../controls/nullability.js";
import { responseDescriptorAt } from "../controls/paths.js";
import { readDescriptorType, responseMetadata, validateDescriptorMetadata } from "../descriptors/metadata.js";
import { loadDescriptorNode, loadMemberArray, readBinaryFormat } from "../descriptors/response.js";
import { loadSensitivity } from "../descriptors/sensitivity.js";
import { loadLifecycle } from "../lifecycle/loader.js";
import { loadPagination } from "../lifecycle/pagination.js";
import type { AbsentResponse, DiscriminatorDefinition, OperationMethod, PaginationDeclaration, Plane, ResponseDescriptor, ResponseLifecycle, ResponseVariant } from "../model/types.js";
import { compileResponsePaths } from "./paths.js";
import { responseConfig } from "./config.js";
import { ARRAY_SUFFIX, LOCATIONS, MEMBER_SEPARATOR, address } from "../../shared/addresses.js";
import { CLOSED_KEYS, KEYS, PATTERNS, TYPES } from "../schema/vocabulary.js";
import { loadNamesByOpening, loadPrivateArtifactOutput } from "../transport/artifacts.js";
import { loadResponseHeaders } from "./headers.js";
import { loadWireFormat } from "../transport/wire.js";
import { consumeNode } from "../validation/budget.js";
import type { NodeBudget } from "../validation/budget.js";
import { fail } from "../validation/errors.js";
import { isNonblankString, isPlainJsonArray, isPlainJsonObject, isSuccessStatus, readOwnDataValue, requireClosedKeys, requireString } from "../validation/json.js";
import { shared } from "../../shared/config.js";
import { validateName } from "../validation/names.js";

const { lifecycle_kinds: LIFECYCLE, sensitivity: SENSITIVITY } = responseConfig.grammar;

const METHODS = shared.http.methods;

function loadResponseVariant(context: ContractValidationContext, obj: object, budget: NodeBudget, plane: Plane, method: OperationMethod, explicitRead: boolean): ResponseVariant {
  requireClosedKeys(obj, CLOSED_KEYS.response_variant);
  const statusRaw = readOwnDataValue(obj, KEYS.status);
  if (!statusRaw.present || !isSuccessStatus(statusRaw.value)) {
    fail();
  }
  const lifecycleRaw = readOwnDataValue(obj, KEYS.lifecycle);
  if (!lifecycleRaw.present || !isPlainJsonObject(lifecycleRaw.value)) {
    fail();
  }
  const lifecycle = loadLifecycle(context, lifecycleRaw.value, statusRaw.value, plane);
  const wire = loadWireFormat(context, obj);
  const headers = loadResponseHeaders(context, readOwnDataValue(obj, KEYS.headers), budget);
  const rootRaw = readOwnDataValue(obj, KEYS.root);
  const membersRaw = readOwnDataValue(obj, KEYS.members);
  let root: ResponseDescriptor | null = null;
  let selectablePaths: readonly string[] = Object.freeze([]);
  let credentialMaterialWithheld: readonly string[] = Object.freeze([]);
  if (rootRaw.present) {
    if (!isPlainJsonObject(rootRaw.value)) {
      fail();
    }
    const rootType = readDescriptorType(rootRaw.value);
    if (rootType === TYPES.object) {
      requireClosedKeys(rootRaw.value, CLOSED_KEYS.root);
      consumeNode(context, budget, 1);
      validateDescriptorMetadata(context, rootRaw.value);
      const sensitivity = loadSensitivity(rootRaw.value, "response", rootType, false);
      if (!membersRaw.present || !isPlainJsonArray(membersRaw.value, context.limits.maxArrayLength) || membersRaw.value.length === 0) {
        fail();
      }
      const members = loadMemberArray(
        context,
        membersRaw.value,
        responseConfig.bounds.depth.root_members,
        budget,
        sensitivity?.when === SENSITIVITY.when.always,
      );
      root = Object.freeze({
        type: rootType,
        binaryFormat: readBinaryFormat(rootRaw.value),
        ...responseMetadata(context, rootRaw.value),
        ...(sensitivity === undefined ? {} : { sensitivity }),
        members: Object.freeze(members),
      });
    } else {
      if (membersRaw.present) {
        fail();
      }
      root = loadDescriptorNode(context, rootRaw.value, CLOSED_KEYS.root, 1, budget);
    }
    const compiled = compileResponsePaths(root);
    selectablePaths = compiled.selectable;
    credentialMaterialWithheld = compiled.withheld;
  } else if (membersRaw.present) {
    fail();
  }
  const nullableContainersRaw = readOwnDataValue(obj, KEYS.nullable_containers);
  let nullableContainers: readonly string[] | undefined;
  if (nullableContainersRaw.present) {
    if (root === null) {fail();}
    nullableContainers = loadNullableContainers(context, nullableContainersRaw.value, root, credentialMaterialWithheld);
  }
  const paginationRaw = readOwnDataValue(obj, KEYS.pagination);
  let pagination: PaginationDeclaration | undefined;
  if (paginationRaw.present) {
    if (!isPlainJsonObject(paginationRaw.value) || (method !== METHODS.get && !explicitRead) || lifecycle.kind !== LIFECYCLE.terminal || root?.type !== TYPES.object) {
      fail();
    }
    const loadedPagination = loadPagination(context, paginationRaw.value, method);
    pagination = loadedPagination;
    if (loadedPagination.collectionPath.includes(MEMBER_SEPARATOR) || loadedPagination.collectionPath.includes(ARRAY_SUFFIX)) {fail();}
    const collection = root?.members?.find((member) => member.name === loadedPagination.collectionPath);
    if (collection?.type !== TYPES.array || collection.items === undefined) {
      fail();
    }
    const controls = [loadedPagination.continuationUriPath, loadedPagination.continuationTokenPath].filter((value): value is string => value !== undefined);
    if (new Set(controls).size !== controls.length || controls.includes(loadedPagination.collectionPath)) {fail();}
    for (const control of controls) {
      if (responseDescriptorAt(root, control)?.type !== TYPES.string) {fail();}
    }
    const hidden = new Set(controls.map((control) => address(LOCATIONS.response, control)));
    selectablePaths = Object.freeze(selectablePaths.filter((path) => !hidden.has(path)));
  }

  const resultCollectionRaw = readOwnDataValue(obj, KEYS.result_collection);
  let resultCollection: { readonly collectionPath: string } | undefined;
  if (resultCollectionRaw.present) {
    if (
      !isPlainJsonObject(resultCollectionRaw.value) ||
      pagination !== undefined ||
      (method !== METHODS.get && !explicitRead) ||
      lifecycle.kind !== LIFECYCLE.terminal ||
      root?.type !== TYPES.object
    ) {
      fail();
    }
    requireClosedKeys(resultCollectionRaw.value, CLOSED_KEYS.result_collection);
    const collectionPath = requireString(resultCollectionRaw.value, KEYS.collection_path);
    if (collectionPath.includes(MEMBER_SEPARATOR) || collectionPath.includes(ARRAY_SUFFIX) || !PATTERNS.safe_name_segment.test(collectionPath)) {
      fail();
    }
    validateName(context, collectionPath);
    const collection = root.members?.find((member) => member.name === collectionPath);
    if (collection?.type !== TYPES.array || collection.items === undefined) {
      fail();
    }
    resultCollection = Object.freeze({ collectionPath });
  }
  const discriminatorsRaw = readOwnDataValue(obj, KEYS.discriminators);
  let discriminators: readonly DiscriminatorDefinition[] | undefined;
  if (discriminatorsRaw.present) {
    if (root === null) {
      fail();
    }
    discriminators = loadDiscriminators(context, discriminatorsRaw.value, true, budget);
    validateDiscriminatorDescriptors(discriminators, (path) => responseDescriptorAt(root, path));
    validateDiscriminatedMembers(discriminatedPaths(root), discriminators, (path) => responseDescriptorAt(root, path));
  } else if (root !== null && discriminatedPaths(root).length > 0) {
    fail();
  }

  const privateArtifactOutputRaw = readOwnDataValue(obj, KEYS.private_artifact_output);
  let privateArtifactOutput: ResponseVariant["privateArtifactOutput"];
  if (privateArtifactOutputRaw.present) {
    privateArtifactOutput = loadPrivateArtifactOutput(context, privateArtifactOutputRaw.value, root);
  }
  const namesByOpeningRaw = readOwnDataValue(obj, KEYS.names_by_opening);
  const namesByOpening = namesByOpeningRaw.present ? loadNamesByOpening(context, namesByOpeningRaw.value, root) : undefined;
  return Object.freeze({
    status: statusRaw.value,
    lifecycle,
    ...wire,
    ...(headers === undefined ? {} : { headers }),
    root,
    ...(pagination === undefined ? {} : { pagination }),
    ...(resultCollection === undefined ? {} : { resultCollection }),
    ...(discriminators === undefined ? {} : { discriminators }),
    selectablePaths,
    ...(nullableContainers === undefined ? {} : { nullableContainers }),
    ...(credentialMaterialWithheld.length === 0 ? {} : { credentialMaterialWithheld }),
    ...(privateArtifactOutput === undefined ? {} : { privateArtifactOutput }),
    ...(namesByOpening === undefined ? {} : { namesByOpening }),
  });
}

const ABSENT = responseConfig.grammar.absent_lifecycle;

interface LoadedResponses {
  readonly variants: readonly ResponseVariant[];
  readonly absent: readonly AbsentResponse[];
}

function declaresAbsent(obj: object): boolean {
  const lifecycleRaw = readOwnDataValue(obj, KEYS.lifecycle);
  return lifecycleRaw.present && isPlainJsonObject(lifecycleRaw.value) && readOwnDataValue(lifecycleRaw.value, KEYS.kind).value === ABSENT.kind;
}

function loadAbsentResponse(context: ContractValidationContext, obj: object, method: OperationMethod): AbsentResponse {
  requireClosedKeys(obj, CLOSED_KEYS.absent_variant);
  const status = readOwnDataValue(obj, KEYS.status).value;
  if (method !== METHODS.get || typeof status !== "number" || !ABSENT.statuses.includes(status)) {
    fail();
  }
  const lifecycle = readOwnDataValue(obj, KEYS.lifecycle).value as object;
  requireClosedKeys(lifecycle, CLOSED_KEYS.lifecycle_absent);
  const codesRaw = readOwnDataValue(lifecycle, KEYS.error_codes);
  if (!codesRaw.present || !isPlainJsonArray(codesRaw.value, context.limits.maxArrayLength) || codesRaw.value.length === 0) {
    fail();
  }
  const errorCodes = codesRaw.value.map((code) => {
    if (!isNonblankString(code)) {
      fail();
    }
    return code;
  });
  if (new Set(errorCodes).size !== errorCodes.length) {
    fail();
  }
  return Object.freeze({ status, errorCodes: Object.freeze(errorCodes) });
}

export function loadResponseVariants(context: ContractValidationContext, obj: object, plane: Plane, method: OperationMethod, explicitRead: boolean): LoadedResponses {
  requireClosedKeys(obj, CLOSED_KEYS.response_container);
  const variantsRaw = readOwnDataValue(obj, KEYS.variants);
  if (!variantsRaw.present || !isPlainJsonArray(variantsRaw.value, context.limits.maxVariants) || variantsRaw.value.length === 0) {
    fail();
  }
  const budget: NodeBudget = { count: 0 };
  const variants: ResponseVariant[] = [];
  const absent: AbsentResponse[] = [];
  const statuses = new Set<number>();
  for (const raw of variantsRaw.value) {
    if (!isPlainJsonObject(raw)) {
      fail();
    }
    const variant = declaresAbsent(raw) ? loadAbsentResponse(context, raw, method) : loadResponseVariant(context, raw, budget, plane, method, explicitRead);
    if (statuses.has(variant.status)) {
      fail();
    }
    statuses.add(variant.status);
    if ("errorCodes" in variant) absent.push(variant);
    else variants.push(variant);
  }
  if (variants.length === 0) {
    fail();
  }
  for (const variant of variants) {
    const resultStatus = variant.lifecycle.kind === LIFECYCLE.fabric_core_lro ? (variant.lifecycle as Extract<ResponseLifecycle, { readonly kind: "fabric_core_lro" }>).resultStatus : undefined;
    if (resultStatus !== undefined) {
      const result = variants.find((candidate) => candidate.status === resultStatus);
      if (result === undefined || result.root === null) {
        fail();
      }
    }
  }
  return Object.freeze({ variants: Object.freeze(variants), absent: Object.freeze(absent) });
}
