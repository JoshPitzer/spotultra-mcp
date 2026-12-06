import { readRequestDescriptorType, requestMetadata, validateDescriptorMetadata } from "./metadata.js";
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
import { bounds } from "../validation/options.js";

const { sensitivity: SENSITIVITY } = descriptorsConfig.grammar;

const DYNAMIC_SCALAR_MEMBER_KEYS: ReadonlySet<string> = new Set([...CLOSED_KEYS.dynamic_scalar_record, KEYS.name, KEYS.required]);

export function loadRequestDescriptorNode(
  obj: object,
  allowedKeys: ReadonlySet<string>,
  depth: number,
  budget: NodeBudget,
  inheritedAlways = false,
  arrayItem = false,
): RequestDescriptor {
  requireClosedKeys(obj, allowedKeys);
  consumeNode(budget, depth);

  if (readOwnDataValue(obj, KEYS.type).value === TYPES.dynamic_scalar) {
    if (!arrayItem) {fail();}
    requireClosedKeys(obj, CLOSED_KEYS.dynamic_scalar_record);
    return Object.freeze({ type: TYPES.dynamic_scalar as RequestDescriptor["type"] });
  }
  validateDescriptorMetadata(obj);
  const type = readRequestDescriptorType(obj);
  if (type === TYPES.dynamic_scalar) {fail();}
  const sensitivity = loadSensitivity(obj, "request", type, inheritedAlways);
  const credentialAlways = inheritedAlways || sensitivity?.when === SENSITIVITY.when.always;
  const metadata = requestMetadata(obj);
  const itemsRaw = readOwnDataValue(obj, KEYS.items);
  const membersRaw = allowedKeys.has(KEYS.members)
    ? readOwnDataValue(obj, KEYS.members)
    : { present: false, value: undefined };

  if (type === TYPES.array) {
    if (!itemsRaw.present || !isPlainJsonObject(itemsRaw.value) || membersRaw.present) {
      fail();
    }
    const items = loadRequestDescriptorNode(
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
      !isPlainJsonArray(membersRaw.value, bounds().maxArrayLength) ||
      membersRaw.value.length === 0
    ) {
      fail();
    }
    const members = loadRequestMemberArray(membersRaw.value, depth + 1, budget, credentialAlways, arrayItem);
    return Object.freeze({ type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), members: Object.freeze(members) });
  }
  if (membersRaw.present) {
    fail();
  }
  return Object.freeze({ type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }) });
}

function loadDiscriminatedScalarMember(rawMember: object, depth: number, budget: NodeBudget, seenNames: Set<string>, seenPrefixes: Set<string>): RequestMember {
  requireClosedKeys(rawMember, CLOSED_KEYS.request_discriminated_scalar_member);
  consumeNode(budget, depth);
  const name = requireString(rawMember, KEYS.name);
  validateName(name);
  if (name.includes(descriptorsConfig.syntax.request_member_forbidden_character)) {
    fail();
  }
  registerMemberName(name, seenNames, seenPrefixes);
  const required = readOwnDataValue(rawMember, KEYS.required).present ? requireBoolean(rawMember, KEYS.required) : false;
  return Object.freeze({ name, required, type: TYPES.discriminated_scalar as RequestMember["type"] });
}

export function loadRequestMemberArray(
  rawMembers: readonly unknown[],
  depth: number,
  budget: NodeBudget,
  inheritedAlways = false,
  elementMembers = false,
): RequestMember[] {
  const members: RequestMember[] = [];
  const seenNames = new Set<string>();
  const seenPrefixes = new Set<string>();
  for (const rawMember of rawMembers) {
    if (!isPlainJsonObject(rawMember)) {
      fail();
    }
    if (readOwnDataValue(rawMember, KEYS.type).value === TYPES.discriminated_scalar) {
      members.push(loadDiscriminatedScalarMember(rawMember, depth, budget, seenNames, seenPrefixes));
      continue;
    }
    if (readOwnDataValue(rawMember, KEYS.type).value === TYPES.dynamic_scalar) {
      if (!elementMembers) {fail();}
      requireClosedKeys(rawMember, DYNAMIC_SCALAR_MEMBER_KEYS);
      consumeNode(budget, depth);
      const name = requireString(rawMember, KEYS.name);
      validateName(name);
      if (name.includes(descriptorsConfig.syntax.request_member_forbidden_character)) {
        fail();
      }
      registerMemberName(name, seenNames, seenPrefixes);
      const required = readOwnDataValue(rawMember, KEYS.required).present ? requireBoolean(rawMember, KEYS.required) : false;
      members.push(Object.freeze({ name, required, type: TYPES.dynamic_scalar as RequestDescriptor["type"] }));
      continue;
    }
    requireClosedKeys(rawMember, CLOSED_KEYS.request_member);
    consumeNode(budget, depth);
    validateDescriptorMetadata(rawMember);
    const name = requireString(rawMember, KEYS.name);
    validateName(name);
    if (name.includes(descriptorsConfig.syntax.request_member_forbidden_character)) {
      fail();
    }
    registerMemberName(name, seenNames, seenPrefixes);
    const type = readRequestDescriptorType(rawMember);
    const sensitivity = loadSensitivity(rawMember, "request", type, inheritedAlways);
    const credentialAlways = inheritedAlways || sensitivity?.when === SENSITIVITY.when.always;
    const metadata = requestMetadata(rawMember);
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
      if (type !== TYPES.object || !isPlainJsonArray(nestedMembers.value, bounds().maxArrayLength)) fail();
      members.push(Object.freeze({ name, required, type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), members: Object.freeze(loadRequestMemberArray(nestedMembers.value, depth + 1, budget, credentialAlways)) }));
      continue;
    }
    const credentialInputRaw = readOwnDataValue(rawMember, KEYS.credential_input);
    if (credentialInputRaw.present) {
      members.push(Object.freeze({
        name, required, type, ...metadata,
        ...(sensitivity === undefined ? {} : { sensitivity }),
        credentialInput: loadCredentialInput(credentialInputRaw.value, type, required, sensitivity),
      }));
      continue;
    }
    members.push(Object.freeze({ name, required, type, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }) }));
  }
  return members;
}

export function loadRequestSection(obj: object, budget: NodeBudget): RequestSection {
  requireClosedKeys(obj, CLOSED_KEYS.members_section);
  const membersRaw = readOwnDataValue(obj, KEYS.members);
  if (!membersRaw.present || !isPlainJsonArray(membersRaw.value, bounds().maxArrayLength)) {
    fail();
  }
  const members = loadRequestMemberArray(membersRaw.value, 1, budget);
  return Object.freeze({ members: Object.freeze(members) });
}
