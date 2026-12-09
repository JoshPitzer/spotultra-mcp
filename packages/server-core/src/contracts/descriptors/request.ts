import type { ContractValidationContext } from "../validation/options.js";
import { readRequestDescriptorType, requestMetadata, validateDescriptorMetadata } from "./metadata.js";
import { loadDeprecation } from "./deprecation.js";
import { loadSensitivity } from "./sensitivity.js";
import { descriptorsConfig } from "./config.js";
import type { RequestDescriptor, RequestMember, RequestSection } from "../model/types.js";
import { CLOSED_KEYS, KEYS, TYPES } from "../schema/vocabulary.js";
import { loadCredentialInput } from "../transport/inline.js";
import { consumeNode } from "../validation/budget.js";
import type { NodeBudget } from "../validation/budget.js";
import { fail } from "../validation/errors.js";
import { isPlainJsonArray, isPlainJsonObject, readOwnDataValue, requireBoolean, requireClosedKeys, requireString } from "../validation/json.js";
import { registerMemberName, validateName } from "../validation/names.js";

const { sensitivity: SENSITIVITY } = descriptorsConfig.grammar;

export function loadRequestDescriptorNode(
  context: ContractValidationContext,
  obj: object,
  allowedKeys: ReadonlySet<string>,
  depth: number,
  budget: NodeBudget,
  inheritedAlways = false,
  arrayItem = false,
): RequestDescriptor {
  requireClosedKeys(obj, allowedKeys);
  consumeNode(context, budget, depth);

  if (readOwnDataValue(obj, KEYS.type).value === TYPES.dynamic_scalar) {
    if (!arrayItem) {fail();}
    requireClosedKeys(obj, CLOSED_KEYS.dynamic_scalar_record);
    return Object.freeze({ type: TYPES.dynamic_scalar as RequestDescriptor["type"] });
  }
  validateDescriptorMetadata(context, obj);
  const type = readRequestDescriptorType(obj);
  if (type === TYPES.dynamic_scalar) {fail();}
  const sensitivity = loadSensitivity(obj, "request", type, inheritedAlways);
  const credentialAlways = inheritedAlways || sensitivity?.when === SENSITIVITY.when.always;
  const metadata = requestMetadata(context, obj);
  const itemsRaw = readOwnDataValue(obj, KEYS.items);
  const membersRaw = allowedKeys.has(KEYS.members)
    ? readOwnDataValue(obj, KEYS.members)
    : { present: false, value: undefined };

  if (type === TYPES.array) {
    if (!itemsRaw.present || !isPlainJsonObject(itemsRaw.value) || membersRaw.present) {
      fail();
    }
    const items = loadRequestDescriptorNode(
      context,
      itemsRaw.value,
      CLOSED_KEYS.items,
      depth + 1,
      budget,
      credentialAlways,
      true,
    );
    return Object.freeze({ type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), items });
  }
  if (itemsRaw.present) {
    fail();
  }
  if (type === TYPES.object) {
    if (!membersRaw.present) {
      return Object.freeze({ type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }) });
    }
    if (
      !isPlainJsonArray(membersRaw.value, context.limits.maxArrayLength) ||
      membersRaw.value.length === 0
    ) {
      fail();
    }
    const members = loadRequestMemberArray(context, membersRaw.value, depth + 1, budget, credentialAlways, arrayItem);
    return Object.freeze({ type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), members: Object.freeze(members) });
  }
  if (membersRaw.present) {
    fail();
  }
  return Object.freeze({ type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }) });
}

function loadScalarMember(context: ContractValidationContext, rawMember: object, type: RequestMember["type"], depth: number, budget: NodeBudget, seenNames: Set<string>, seenPrefixes: Set<string>): RequestMember {
  requireClosedKeys(rawMember, CLOSED_KEYS.request_scalar_member);
  consumeNode(context, budget, depth);
  const name = requireString(rawMember, KEYS.name);
  validateName(context, name);
  if (name.includes(descriptorsConfig.syntax.request_member_forbidden_character)) {
    fail();
  }
  registerMemberName(name, seenNames, seenPrefixes);
  const required = readOwnDataValue(rawMember, KEYS.required).present ? requireBoolean(rawMember, KEYS.required) : false;
  return Object.freeze({ name, required, type });
}

function markedDeprecated(rawMember: object, name: string): Pick<RequestMember, "deprecated"> {
  const deprecated = loadDeprecation(rawMember, name);
  return deprecated === undefined ? {} : { deprecated };
}

export function loadRequestMemberArray(
  context: ContractValidationContext,
  rawMembers: readonly unknown[],
  depth: number,
  budget: NodeBudget,
  inheritedAlways = false,
  arrayItem = false,
): RequestMember[] {
  const members: RequestMember[] = [];
  const seenNames = new Set<string>();
  const seenPrefixes = new Set<string>();
  for (const rawMember of rawMembers) {
    if (!isPlainJsonObject(rawMember)) {
      fail();
    }
    const declared = readOwnDataValue(rawMember, KEYS.type).value;
    if (declared === TYPES.discriminated_scalar || declared === TYPES.dynamic_scalar) {
      if (declared === TYPES.dynamic_scalar && !arrayItem) {
        fail();
      }
      members.push(loadScalarMember(context, rawMember, declared as RequestMember["type"], depth, budget, seenNames, seenPrefixes));
      continue;
    }
    requireClosedKeys(rawMember, CLOSED_KEYS.request_member);
    consumeNode(context, budget, depth);
    validateDescriptorMetadata(context, rawMember);
    const name = requireString(rawMember, KEYS.name);
    validateName(context, name);
    if (name.includes(descriptorsConfig.syntax.request_member_forbidden_character)) {
      fail();
    }
    registerMemberName(name, seenNames, seenPrefixes);
    const type = readRequestDescriptorType(rawMember);
    const sensitivity = loadSensitivity(rawMember, "request", type, inheritedAlways);
    const credentialAlways = inheritedAlways || sensitivity?.when === SENSITIVITY.when.always;
    const metadata = { ...requestMetadata(context, rawMember), ...markedDeprecated(rawMember, name) };
    const requiredRaw = readOwnDataValue(rawMember, KEYS.required);
    const required = requiredRaw.present ? requireBoolean(rawMember, KEYS.required) : false;
    const recursiveRaw = readOwnDataValue(rawMember, KEYS.recursive);
    const recursive = recursiveRaw.present;
    if (recursive && recursiveRaw.value !== true) {
      fail();
    }
    const itemsRaw = readOwnDataValue(rawMember, KEYS.items);
    if (recursive) {
      if ((type !== TYPES.array && type !== TYPES.object) || itemsRaw.present || readOwnDataValue(rawMember, KEYS.credential_input).present) {
        fail();
      }
      members.push(Object.freeze({ name, required, type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), recursive: true }));
      continue;
    }
    if (type === TYPES.array) {
      if (!itemsRaw.present || !isPlainJsonObject(itemsRaw.value) || readOwnDataValue(rawMember, KEYS.credential_input).present) {
        fail();
      }
      const items = loadRequestDescriptorNode(
        context,
        itemsRaw.value,
        CLOSED_KEYS.items,
        depth + 1,
        budget,
        credentialAlways,
        true,
      );
      members.push(Object.freeze({ name, required, type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), items }));
      continue;
    }
    if (itemsRaw.present) {
      fail();
    }
    const nestedMembers = readOwnDataValue(rawMember, KEYS.members);
    if (nestedMembers.present) {
      if (type !== TYPES.object || !isPlainJsonArray(nestedMembers.value, context.limits.maxArrayLength)) fail();
      members.push(Object.freeze({ name, required, type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), members: Object.freeze(loadRequestMemberArray(context, nestedMembers.value, depth + 1, budget, credentialAlways)) }));
      continue;
    }
    const credentialInputRaw = readOwnDataValue(rawMember, KEYS.credential_input);
    if (credentialInputRaw.present) {
      members.push(Object.freeze({
        name, required, type, ...metadata,
        ...(sensitivity === undefined ? {} : { sensitivity }),
        credentialInput: loadCredentialInput(context, credentialInputRaw.value, type, required, sensitivity),
      }));
      continue;
    }
    members.push(Object.freeze({ name, required, type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }) }));
  }
  return members;
}

export function loadRequestSection(context: ContractValidationContext, obj: object, budget: NodeBudget): RequestSection {
  requireClosedKeys(obj, CLOSED_KEYS.members_section);
  const membersRaw = readOwnDataValue(obj, KEYS.members);
  if (!membersRaw.present || !isPlainJsonArray(membersRaw.value, context.limits.maxArrayLength)) {
    fail();
  }
  const members = loadRequestMemberArray(context, membersRaw.value, 1, budget);
  return Object.freeze({ members: Object.freeze(members) });
}
