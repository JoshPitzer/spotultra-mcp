import type { ContractValidationContext } from "../validation/options.js";
import { shared } from "../../shared/config.js";
import { loaderConfig } from "./config.js";
import { loadConcurrency } from "../controls/concurrency.js";
import { compileRequestCredentialPaths, compileSqlTokenFields, sqlTokenPaths, validateCredentialControls } from "../controls/credentials.js";
import { validateHost } from "../controls/host.js";
import { loadDiscriminators, loadMemberGroups, loadRequiredWrappers, validateSchema3RequestControls } from "../controls/discriminators.js";
import { validateSchema3RequestIdentity } from "../controls/identity.js";
import { loadRequestBodySection } from "../descriptors/body.js";
import { loadRequestSection } from "../descriptors/request.js";
import { validatePostReadPaginationTargets } from "../lifecycle/pagination-targets.js";
import { validateWorkspace, validateShortcut } from "../lifecycle/resources.js";
import { validateJob } from "../lifecycle/job.js";
import { validateRefresh } from "../lifecycle/refresh.js";
import { compileRecovery } from "../lifecycle/recovery.js";
import { loadLifecycleTracking } from "../lifecycle/tracking.js";
import { loadTransport } from "../transport/operation.js";
import { loadNotFoundDiagnostic } from "./diagnostics.js";
import { validSelector } from "../schema/selector.js";
import { freezeSourceDocument } from "./source.js";
import type { DiscriminatorDefinition, EtagConcurrencyPolicy, ExecutionIdentity, LoadedOperationContract, MemberGroup, OperationMethod, PaginationDeclaration, Plane, RequestBodySection, RequestMember, RequestSection, RequiredWrapper } from "../model/types.js";
import { loadResponseVariants } from "../response/variants.js";
import { compileResponseVariantPaths } from "../response/paths.js";
import { ARRAY_SUFFIX, LOCATIONS, address, memberPrefix } from "../../shared/addresses.js";
import { CLOSED_KEYS, EXECUTION_IDENTITIES, KEYS, PATTERNS, TYPES } from "../schema/vocabulary.js";
import type { NodeBudget } from "../validation/budget.js";
import { fail, failUnsupported } from "../validation/errors.js";
import { isNonblankString, isPlainJsonObject, readOwnDataValue, requireClosedKeys, requireString, utf8Bytes } from "../validation/json.js";
import { validateOperationPath } from "../validation/names.js";

const METHODS: ReadonlySet<string> = new Set(Object.values(shared.http.methods));
const { lifecycle_kinds: LIFECYCLE, read_effect: READ_EFFECT } = loaderConfig.grammar;
const RESERVED_HEADER_PARAMETERS: ReadonlySet<string> = new Set([shared.http.headers.authorization, shared.http.headers.content_type]);

export function loadOperationContractUnsafe(context: ContractValidationContext, input: unknown): LoadedOperationContract {
  if (!isPlainJsonObject(input)) {
    failUnsupported();
  }

  const document = readOwnDataValue(input, KEYS.document);
  if (!document.present || document.value !== shared.contract.document) {
    failUnsupported();
  }

  requireClosedKeys(input, CLOSED_KEYS.top_level);

  const planeRaw = readOwnDataValue(input, KEYS.plane);
  if (!planeRaw.present || typeof planeRaw.value !== "string" || !PATTERNS.plane.test(planeRaw.value)) {
    fail();
  }
  const plane = planeRaw.value as Plane;

  const spotultraId = requireString(input, KEYS.spotultra_id);
  if (!PATTERNS.spotultra_id.test(spotultraId) || utf8Bytes(spotultraId) > context.limits.maxIdentifierBytes) {
    fail();
  }

  const operation = requireString(input, KEYS.operation);
  if (!isNonblankString(operation) || utf8Bytes(operation) > context.limits.maxOperationNameBytes) {
    fail();
  }

  const methodRaw = requireString(input, KEYS.method);
  if (!METHODS.has(methodRaw)) {
    fail();
  }
  const method = methodRaw as OperationMethod;

  const effectRaw = readOwnDataValue(input, KEYS.effect);
  const explicitRead = effectRaw.present;
  if (explicitRead && (effectRaw.value !== READ_EFFECT || method !== shared.http.methods.post)) {
    fail();
  }

  const path = requireString(input, KEYS.path);
  validateOperationPath(context, path);
  if (path.includes(shared.paths.query_delimiter)) {
    fail();
  }

  const host = requireString(input, KEYS.host);
  const executionIdentityRaw = readOwnDataValue(input, KEYS.execution_identity);
  let executionIdentity: ExecutionIdentity | undefined;
  if (executionIdentityRaw.present) {
    if (typeof executionIdentityRaw.value !== "string" || !EXECUTION_IDENTITIES.has(executionIdentityRaw.value)) {
      fail();
    }
    executionIdentity = executionIdentityRaw.value as ExecutionIdentity;
  }

  const requestBudget: NodeBudget = { count: 0 };
  const readSection = (key: string): RequestSection | null => {
    const raw = readOwnDataValue(input, key);
    if (!raw.present) {
      return null;
    }
    if (!isPlainJsonObject(raw.value)) {
      fail();
    }
    return loadRequestSection(context, raw.value, requestBudget);
  };
  const hostParameters = readSection(KEYS.host_parameters);
  const pathParameters = readSection(KEYS.path_parameters);
  const queryParameters = readSection(KEYS.query_parameters);
  const headerParameters = readSection(KEYS.header_parameters);
  if (headerParameters?.members.some((member) => RESERVED_HEADER_PARAMETERS.has(member.name.toLowerCase()))) {
    fail();
  }
  const bodyRaw = readOwnDataValue(input, KEYS.body);
  let body: RequestBodySection | null = null;
  if (bodyRaw.present) {
    if (!isPlainJsonObject(bodyRaw.value)) {
      fail();
    }
    body = loadRequestBodySection(context, bodyRaw.value, requestBudget, method !== shared.http.methods.get && !explicitRead);
  }

  const responseRaw = readOwnDataValue(input, KEYS.response);
  if (!responseRaw.present || !isPlainJsonObject(responseRaw.value)) {
    fail();
  }
  const { variants: responseVariants, absent: absentResponses } = loadResponseVariants(context, responseRaw.value, plane, method, explicitRead);
  if (explicitRead) {
    const paginated = responseVariants.filter((variant) => variant.pagination !== undefined);
    const targets = new Set(paginated.map((variant) => {
      const pagination = variant.pagination as PaginationDeclaration;
      return pagination.tokenQueryParameter === undefined
        ? address(LOCATIONS.body, pagination.tokenBodyMember as string)
        : address(LOCATIONS.query, pagination.tokenQueryParameter);
    }));

    if ((paginated.length > 0 && targets.size !== 1) || responseVariants.some(
      (variant) => variant.lifecycle.kind !== LIFECYCLE.terminal && variant.lifecycle.kind !== LIFECYCLE.fabric_core_lro,
    )) {
      fail();
    }
  }
  const { selectablePaths, credentialMaterialWithheld } = compileResponseVariantPaths(responseVariants);

  const requestCredentialPaths = compileRequestCredentialPaths(
    pathParameters,
    queryParameters,
    headerParameters,
    body,
  );

  const sqlTokenFields = compileSqlTokenFields(pathParameters, queryParameters, headerParameters, body);

  let requestDiscriminators: readonly DiscriminatorDefinition[] = Object.freeze([]);
  let requiredWrappers: readonly RequiredWrapper[] = Object.freeze([]);
  let memberGroups: readonly MemberGroup[] = Object.freeze([]);
  if (bodyRaw.present && isPlainJsonObject(bodyRaw.value)) {
    const discriminatorsRaw = readOwnDataValue(bodyRaw.value, KEYS.discriminators);
    if (discriminatorsRaw.present) {
      requestDiscriminators = loadDiscriminators(context, discriminatorsRaw.value, false, requestBudget);
    }
    const wrappersRaw = readOwnDataValue(bodyRaw.value, KEYS.required_wrappers);
    if (wrappersRaw.present) {
      requiredWrappers = loadRequiredWrappers(context, wrappersRaw.value);
    }
    const groupsRaw = readOwnDataValue(bodyRaw.value, KEYS.member_groups);
    if (groupsRaw.present) {
      memberGroups = loadMemberGroups(context, groupsRaw.value);
    }
  }
  validateSchema3RequestIdentity(path, pathParameters, queryParameters);
  validateSchema3RequestControls(body, requestDiscriminators, requiredWrappers, memberGroups);
  if (explicitRead && responseVariants.some((variant) => variant.pagination !== undefined)) {
    validatePostReadPaginationTargets(responseVariants, queryParameters, body, requestDiscriminators, requiredWrappers);
  }

  const concurrencyRaw = readOwnDataValue(input, KEYS.concurrency);
  let concurrency: EtagConcurrencyPolicy | null = null;
  if (concurrencyRaw.present) {
    if (!isPlainJsonObject(concurrencyRaw.value)) {
      fail();
    }
    const policy = loadConcurrency(context, concurrencyRaw.value, plane, spotultraId, method);
    concurrency = policy;
    if (policy.apply.location === LOCATIONS.header) {
      if ((headerParameters?.members ?? []).some((member) => member.name.toLowerCase() === policy.apply.name.toLowerCase())) {fail();}
    } else {
      const applyName = policy.apply.name;
      if (
        applyName.includes(ARRAY_SUFFIX) ||
        body === null ||
        body.root.type !== TYPES.object ||
        body.members === undefined ||
        body.members.some((member) => member.name === applyName || member.name.startsWith(memberPrefix(applyName)) || applyName.startsWith(memberPrefix(member.name)))
      ) {fail();}
    }
  }
  if (explicitRead && concurrency !== null) {fail();}
  validateHost(host, hostParameters, responseVariants, concurrency);
  validateCredentialControls(
    [
      ...requestCredentialPaths.unsupported.map((entry) => entry.path),
      ...requestCredentialPaths.conditional,
      ...sqlTokenPaths(sqlTokenFields),
    ],
    responseVariants,
    requestDiscriminators,
    requiredWrappers,
    memberGroups,
    concurrency,
  );

  const recovery = compileRecovery(responseVariants, pathParameters, method, explicitRead);
  const sourceDocument = freezeSourceDocument(context, input);
  const selector = sourceDocument[KEYS.selector];
  if (selector !== undefined && !validSelector(selector)) fail();
  const notFoundDiagnostic = loadNotFoundDiagnostic(context, sourceDocument[KEYS.diagnostics], method);
  validateWorkspace(context, sourceDocument[KEYS.workspace], method, responseVariants);
  validateShortcut(sourceDocument[KEYS.shortcut], plane, spotultraId, method);
  const inputs: Readonly<Record<string, readonly RequestMember[] | undefined>> = {
    [LOCATIONS.path]: pathParameters?.members, [LOCATIONS.query]: queryParameters?.members, [LOCATIONS.header]: headerParameters?.members, [LOCATIONS.body]: body?.members,
  };
  validateJob(context, sourceDocument, method, (input) => Object.entries(inputs).some(([location, members]) => members?.some((member) => address(location, member.name) === input) === true));
  validateRefresh(context, sourceDocument[KEYS.refresh], plane, spotultraId, method);
  const lifecycleTracking = loadLifecycleTracking(context, sourceDocument[KEYS.lifecycle_tracking], plane, method, responseVariants);
  const transport = loadTransport(sourceDocument.transport, { body, pathParameters, queryParameters, headerParameters, responseVariants });
  return Object.freeze({
    sourceDocument,
    ...(notFoundDiagnostic ? { notFoundDiagnostic } : {}),
    ...(lifecycleTracking ? { lifecycleTracking } : {}),
    ...(transport ? { transport } : {}),
    ...(recovery ? { recovery } : {}),
    plane,
    spotultraId,
    operation,
    method,
    ...(explicitRead ? { effect: READ_EFFECT as NonNullable<LoadedOperationContract["effect"]> } : {}),
    path,
    host,
    ...(executionIdentity === undefined ? {} : { executionIdentity }),
    hostParameters,
    pathParameters,
    queryParameters,
    headerParameters,
    body,
    responseVariants,
    ...(absentResponses.length === 0 ? {} : { absentResponses }),
    requestDiscriminators,
    requiredWrappers,
    ...(memberGroups.length === 0 ? {} : { memberGroups }),
    concurrency,
    selectablePaths,
    ...(requestCredentialPaths.unsupported.length === 0 ? {} : { unsupportedCredentialInputs: requestCredentialPaths.unsupported }),
    ...(sqlTokenFields.length === 0 ? {} : { sqlTokenFields }),
    ...(requestCredentialPaths.conditional.length === 0 ? {} : { conditionalCredentialInputPaths: requestCredentialPaths.conditional }),
    ...(credentialMaterialWithheld.length === 0 ? {} : { credentialMaterialWithheld }),
  });
}
