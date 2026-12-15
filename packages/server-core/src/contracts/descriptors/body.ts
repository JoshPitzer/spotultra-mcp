import type { ContractValidationContext } from "../validation/options.js";
import { loadRequestDescriptorNode, loadRequestMemberArray } from "./request.js";
import type { RequestBodySection } from "../model/types.js";
import { CLOSED_KEYS, KEYS, TYPES } from "../schema/vocabulary.js";
import { loadPrivateMultipartFile } from "../transport/artifacts.js";
import { loadInlineBinary, loadInlineMultipartFile } from "../transport/inline.js";
import { loadWireFormat } from "../transport/wire.js";
import type { NodeBudget } from "../validation/budget.js";
import { fail } from "../validation/errors.js";
import { isPlainJsonArray, isPlainJsonObject, readOwnDataValue, requireBoolean, requireClosedKeys } from "../validation/json.js";
import { descriptorsConfig } from "./config.js";

export function loadRequestBodySection(
  context: ContractValidationContext,
  obj: object,
  budget: NodeBudget,
  effectiveWrite: boolean,
): RequestBodySection {
  requireClosedKeys(obj, CLOSED_KEYS.request_body);
  const required = requireBoolean(obj, KEYS.required);
  const additionalPropertiesAllowed = requireBoolean(obj, KEYS.additional_properties_allowed);
  const rootRaw = readOwnDataValue(obj, KEYS.root);
  if (!rootRaw.present || !isPlainJsonObject(rootRaw.value)) {
    fail();
  }
  const root = loadRequestDescriptorNode(
    context,
    rootRaw.value,
    CLOSED_KEYS.root,
    1,
    budget,
  );
  const wire = loadWireFormat(context, obj, root);
  const membersRaw = readOwnDataValue(obj, KEYS.members);
  if (root.type === TYPES.object) {
    if (
      !membersRaw.present ||
      !isPlainJsonArray(membersRaw.value, context.limits.maxArrayLength) ||
      membersRaw.value.length === 0
    ) {
      fail();
    }
    const members = loadRequestMemberArray(
      context,
      membersRaw.value,
      descriptorsConfig.bounds.depth.root_members,
      budget,
      root.sensitivity?.when === descriptorsConfig.grammar.sensitivity.when.always,
    );
    if (readOwnDataValue(obj, KEYS.inline_binary).present || readOwnDataValue(obj, KEYS.inline_multipart_file).present) {
      fail();
    }

    const privateMultipartRaw = readOwnDataValue(obj, KEYS.private_multipart_file);
    return Object.freeze({
      required,
      additionalPropertiesAllowed,
      root,
      ...wire,
      members: Object.freeze(members),
      ...(privateMultipartRaw.present
        ? {
            privateMultipartFile: loadPrivateMultipartFile(
              context,
              privateMultipartRaw.value,
              root,
              required,
              additionalPropertiesAllowed,
              members,
              effectiveWrite,
            ),
          }
        : {}),
    });
  }
  if (membersRaw.present) {
    fail();
  }

  if (readOwnDataValue(obj, KEYS.private_multipart_file).present) {
    fail();
  }

  const inlineBinaryRaw = readOwnDataValue(obj, KEYS.inline_binary);
  const inlineMultipartRaw = readOwnDataValue(obj, KEYS.inline_multipart_file);
  if (inlineBinaryRaw.present && inlineMultipartRaw.present) {
    fail();
  }
  if (inlineBinaryRaw.present) {
    return Object.freeze({
      required,
      additionalPropertiesAllowed,
      root,
      inlineBinary: loadInlineBinary(inlineBinaryRaw.value, root, required, false, effectiveWrite),
    });
  }
  if (inlineMultipartRaw.present) {
    return Object.freeze({
      required,
      additionalPropertiesAllowed,
      root,
      inlineMultipartFile: loadInlineMultipartFile(context, inlineMultipartRaw.value, root, required, false, effectiveWrite),
    });
  }
  return Object.freeze({ required, additionalPropertiesAllowed, root, ...wire });
}
