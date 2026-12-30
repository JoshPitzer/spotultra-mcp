import { type LoadedOperationContract, isPlainJsonObject, readOwnDataValue } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { LOCATIONS, address, arrayItems, memberPath } from "../shared/addresses.js";
import { requestsConfig } from "./config.js";
import { dataKeys } from "./json.js";
import { RequestCompositionError } from "./types.js";

const xml = requestsConfig.xml;
const { entities, markup } = shared.xml;
const errors = requestsConfig.errors;
const nameText = pattern(shared.xml.name_pattern);
const forbiddenCharacters = pattern(xml.forbidden_characters);

function name(value: string): string {
  if (!nameText.test(value)) throw new RequestCompositionError(errors.xml_policy_invalid);
  return value;
}

export function escaped(value: string, path?: string): string {
  if (forbiddenCharacters.test(value)) throw new RequestCompositionError(errors.xml_invalid, path === undefined ? [] : [{ key: address(LOCATIONS.body, path), path, code: requestsConfig.violations.codes.malformed_value }]);
  return Object.entries(entities).reduce((text, [name, raw]) => text.replaceAll(raw, markup.entity_open + name + markup.entity_close), value);
}

function wrapped(tag: string, content: string): string {
  return markup.tag_open + tag + markup.tag_close + content + markup.end_tag_open + tag + markup.tag_close;
}

export function serializeXml(body: unknown, policy: LoadedOperationContract["transport"]): string {
  if (!policy?.xml_root) throw new RequestCompositionError(errors.xml_policy_required);
  const root = name(policy.xml_root);
  function element(tag: string, value: unknown, path: string): string {
    const safeTag = name(tag);
    if (Array.isArray(value)) {
      const itemName = policy?.xml_array_items?.[path];
      if (itemName) return wrapped(safeTag, value.map((entry) => element(itemName, entry, arrayItems(path))).join(""));
      return value.map((entry) => element(safeTag, entry, arrayItems(path))).join("");
    }
    if (value === null) return markup.tag_open + safeTag + markup.empty_tag_close;
    const content = isPlainJsonObject(value) ? dataKeys(value).map((key) => element(key, readOwnDataValue(value, key).value, path ? memberPath(path, key) : key)).join("") : escaped(String(value), path);
    return wrapped(safeTag, content);
  }
  return element(root, body, "");
}
