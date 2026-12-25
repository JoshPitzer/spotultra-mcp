import type { ContractValidationContext } from "../validation/options.js";
import { readDescriptorType, responseMetadata, validateDescriptorMetadata } from "./metadata.js";
import { loadDeprecation } from "./deprecation.js";
import { loadSensitivity } from "./sensitivity.js";
import type { ResponseDescriptor, ResponseMember } from "../model/types.js";
import { MEMBER_SEPARATOR } from "../../shared/addresses.js";
import { CLOSED_KEYS, KEYS, NAME_SEMANTICS, TYPES } from "../schema/vocabulary.js";
import { shared } from "../../shared/config.js";
import { descriptorsConfig } from "./config.js";
import { consumeNode } from "../validation/budget.js";
import type { NodeBudget } from "../validation/budget.js";
import { fail } from "../validation/errors.js";
import { isPlainJsonArray, isPlainJsonObject, optionalString, readOwnDataValue, requireBoolean, requireClosedKeys, requireString } from "../validation/json.js";
import { registerMemberName, validateName } from "../validation/names.js";

const { name_semantics: { literal: LITERAL }, sensitivity: SENSITIVITY } = descriptorsConfig.grammar;

export function readBinaryFormat(obj: object): boolean {
  const format = optionalString(obj, KEYS.format);
  return format === shared.formats.names.binary;
}

function loadResponseItemsDescriptor(
  context: ContractValidationContext,
  obj: object,
  allowedKeys: ReadonlySet<string>,
  depth: number,
  budget: NodeBudget,
  inheritedAlways: boolean,
): ResponseDescriptor {
  const type = readOwnDataValue(obj, KEYS.type).value;
  if (type !== TYPES.dynamic_scalar_record && type !== TYPES.discriminated_items) {
    return loadDescriptorNode(context, obj, allowedKeys, depth, budget, inheritedAlways);
  }
  if (inheritedAlways) {
    fail();
  }
  requireClosedKeys(obj, CLOSED_KEYS[type as "dynamic_scalar_record" | "discriminated_items"]);
  consumeNode(context, budget, depth);
  return Object.freeze({ type: type as ResponseDescriptor["type"], binaryFormat: false });
}

export function loadDescriptorNode(
  context: ContractValidationContext,
  obj: object,
  allowedKeys: ReadonlySet<string>,
  depth: number,
  budget: NodeBudget,
  inheritedAlways = false,
): ResponseDescriptor {
  requireClosedKeys(obj, allowedKeys);
  consumeNode(context, budget, depth);
  validateDescriptorMetadata(context, obj);

  const type = readDescriptorType(obj);
  const sensitivity = loadSensitivity(obj, "response", type, inheritedAlways);
  const credentialAlways = inheritedAlways || sensitivity?.when === SENSITIVITY.when.always;
  const binaryFormat = readBinaryFormat(obj);
  const metadata = responseMetadata(context, obj);

  const itemsRaw = readOwnDataValue(obj, KEYS.items);
  const membersRaw = allowedKeys.has(KEYS.members) ? readOwnDataValue(obj, KEYS.members) : { present: false, value: undefined };

  if (type === TYPES.array) {
    if (!itemsRaw.present || !isPlainJsonObject(itemsRaw.value)) {
      fail();
    }
    if (membersRaw.present) {
      fail();
    }
    const items = loadResponseItemsDescriptor(
      context,
      itemsRaw.value,
      CLOSED_KEYS.response_items,
      depth + 1,
      budget,
      credentialAlways,
    );
    return Object.freeze({ type, binaryFormat, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), items });
  }

  if (itemsRaw.present) {
    fail();
  }

  if (type === TYPES.object) {
    if (!membersRaw.present) {
      return Object.freeze({ type, binaryFormat, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }) });
    }
    if (!isPlainJsonArray(membersRaw.value, context.limits.maxArrayLength) || membersRaw.value.length === 0) {
      fail();
    }
    const members = loadMemberArray(context, membersRaw.value, depth + 1, budget, credentialAlways);
    return Object.freeze({ type, binaryFormat, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), members: Object.freeze(members) });
  }

  if (membersRaw.present) {
    fail();
  }
  return Object.freeze({ type, binaryFormat, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }) });
}

export function loadMemberArray(
  context: ContractValidationContext,
  rawMembers: readonly unknown[],
  depth: number,
  budget: NodeBudget,
  inheritedAlways = false,
): ResponseMember[] {
  const members: ResponseMember[] = [];
  const seenNames = new Set<string>();
  const seenPrefixes = new Set<string>();
  for (const rawMember of rawMembers) {
    if (!isPlainJsonObject(rawMember)) {
      fail();
    }
    const rawType = readOwnDataValue(rawMember, KEYS.type);
    const discriminatedScalar = rawType.present && rawType.value === TYPES.discriminated_scalar;
    requireClosedKeys(
      rawMember,
      discriminatedScalar ? CLOSED_KEYS.discriminated_scalar_member : CLOSED_KEYS.response_member,
    );
    consumeNode(context, budget, depth);

    const name = requireString(rawMember, KEYS.name);
    validateName(context, name);
    registerMemberName(name, seenNames, seenPrefixes);

    if (discriminatedScalar) {
      const alwaysPresent = requireBoolean(rawMember, KEYS.always_present);
      const sensitivity = loadSensitivity(rawMember, "response", TYPES.discriminated_scalar, inheritedAlways);
      members.push(Object.freeze({
        name,
        type: TYPES.discriminated_scalar as ResponseMember["type"],
        alwaysPresent,
        binaryFormat: false,
        ...(sensitivity === undefined ? {} : { sensitivity }),
      }));
      continue;
    }

    validateDescriptorMetadata(context, rawMember);
    loadDeprecation(rawMember, name);

    const type = readDescriptorType(rawMember);
    const sensitivity = loadSensitivity(rawMember, "response", type, inheritedAlways);
    const credentialAlways = inheritedAlways || sensitivity?.when === SENSITIVITY.when.always;
    const binaryFormat = readBinaryFormat(rawMember);
    const metadata = responseMetadata(context, rawMember);

    const semanticsRaw = readOwnDataValue(rawMember, KEYS.name_semantics);
    let nameSemantics: "literal" | undefined;
    if (semanticsRaw.present) {
      if (
        !name.includes(MEMBER_SEPARATOR) ||
        typeof semanticsRaw.value !== "string" || !NAME_SEMANTICS.has(semanticsRaw.value)
      ) {
        fail();
      }
      if (semanticsRaw.value === LITERAL) {
        nameSemantics = LITERAL as NonNullable<ResponseMember["nameSemantics"]>;
      }
    }
    if (credentialAlways && readOwnDataValue(rawMember, KEYS.aliases).present) {
      fail();
    }

    const alwaysPresentRaw = readOwnDataValue(rawMember, KEYS.always_present);
    if (!alwaysPresentRaw.present || typeof alwaysPresentRaw.value !== "boolean") {
      fail();
    }
    const alwaysPresent: boolean = alwaysPresentRaw.value;

    const recursiveRaw = readOwnDataValue(rawMember, KEYS.recursive);
    const itemsRaw = readOwnDataValue(rawMember, KEYS.items);
    let cutAtRecursion = false;
    if (recursiveRaw.present) {
      if (recursiveRaw.value !== true) {
        fail();
      }
      if (type !== TYPES.array && type !== TYPES.object) {
        fail();
      }
      cutAtRecursion = true;
    }

    if (type === TYPES.array) {
      if (cutAtRecursion) {
        if (itemsRaw.present) {
          fail();
        }
        members.push(Object.freeze({ name, type, alwaysPresent, binaryFormat, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), ...(nameSemantics === undefined ? {} : { nameSemantics }) }));
        continue;
      }
      if (!itemsRaw.present || !isPlainJsonObject(itemsRaw.value)) {
        fail();
      }
      const items = loadResponseItemsDescriptor(
        context,
        itemsRaw.value,
        CLOSED_KEYS.response_items,
        depth + 1,
        budget,
        credentialAlways,
      );
      members.push(Object.freeze({ name, type, alwaysPresent, binaryFormat, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), ...(nameSemantics === undefined ? {} : { nameSemantics }), items }));
      continue;
    }

    if (itemsRaw.present) {
      fail();
    }
    const nestedMembersRaw = readOwnDataValue(rawMember, KEYS.members);
    if (nestedMembersRaw.present) {
      if (type !== TYPES.object || !isPlainJsonArray(nestedMembersRaw.value, context.limits.maxArrayLength)) fail();
      const nested = loadMemberArray(context, nestedMembersRaw.value, depth + 1, budget, credentialAlways);
      members.push(Object.freeze({ name, type, alwaysPresent, binaryFormat, ...metadata, members: Object.freeze(nested), ...(sensitivity === undefined ? {} : { sensitivity }), ...(nameSemantics === undefined ? {} : { nameSemantics }) }));
      continue;
    }
    members.push(Object.freeze({ name, type, alwaysPresent, binaryFormat, ...metadata, ...(sensitivity === undefined ? {} : { sensitivity }), ...(nameSemantics === undefined ? {} : { nameSemantics }) }));
  }
  const acceptedNames = new Set<string>();
  for (const member of members) {
    for (const name of [member.name, ...(member.aliases ?? [])]) {
      if (acceptedNames.has(name)) {fail();}
      acceptedNames.add(name);
    }
  }

  const literalKeys = new Set<string>();
  const structuralPrefixes = new Set<string>();
  for (const member of members) {
    if (member.nameSemantics === LITERAL) {
      literalKeys.add(member.name);
      continue;
    }
    const segments = member.name.split(MEMBER_SEPARATOR);
    for (let index = 1; index <= segments.length; index += 1) {
      structuralPrefixes.add(segments.slice(0, index).join(MEMBER_SEPARATOR));
    }
  }
  for (const key of literalKeys) {
    if (structuralPrefixes.has(key)) {fail();}
  }
  return members;
}
