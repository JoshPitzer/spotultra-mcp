import { memberPath } from "../../shared/addresses.js";
import { shared } from "../../shared/config.js";
import { pattern } from "../../shared/pattern.js";
import { requestDescriptorAt } from "../controls/paths.js";
import type { LoadedOperationContract, ResponseDescriptor } from "../model/types.js";
import { CLOSED_KEYS, TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isPlainJsonArray, isPlainJsonObject, requireClosedKeys } from "../validation/json.js";
import { transportConfig } from "./config.js";

type Transport = NonNullable<LoadedOperationContract["transport"]>;
type Shape = Pick<LoadedOperationContract, "body" | "pathParameters" | "queryParameters" | "headerParameters" | "responseVariants">;

const xmlNameText = pattern(shared.xml.name_pattern);

function entries(raw: unknown): [string, unknown][] {
  if (raw === undefined) return [];
  if (!isPlainJsonObject(raw) || !Object.keys(raw).length) fail();
  return Object.entries(raw);
}

function responsePaths(root: Pick<ResponseDescriptor, "members">, paths: Map<string, string>, prefix = ""): void {
  for (const member of root.members ?? []) {
    const path = prefix ? memberPath(prefix, member.name) : member.name;
    paths.set(path, member.type);
    responsePaths(member.items ?? member, paths, path);
  }
}

function xmlName(value: unknown): boolean {
  return typeof value === "string" && xmlNameText.test(value);
}

export function loadTransport(raw: unknown, shape: Shape): Transport | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainJsonObject(raw) || !Object.keys(raw).length) fail();
  requireClosedKeys(raw, CLOSED_KEYS.transport);
  const { body, pathParameters, queryParameters, responseVariants } = shape;
  const { grammar, syntax } = transportConfig;
  for (const [name, encoding] of entries(raw.path_encoding)) {
    if (encoding !== grammar.path_encoding.segments || !pathParameters?.members.some((m) => m.name === name && m.type === TYPES.string)) fail();
  }
  for (const [name, encoding] of entries(raw.query_serialization)) {
    if (typeof encoding !== "string" || !Object.values(grammar.query_serialization).includes(encoding) || !queryParameters?.members.some((m) => m.name === name && m.type === TYPES.array)) fail();
  }
  if (raw.metadata_header !== undefined) {
    const member = shape.headerParameters?.members.find((m) => m.name === raw.metadata_header);
    if (raw.metadata_header !== syntax.metadata_header || member?.type !== TYPES.object || member.members || member.recursive || member.nullable) fail();
  }
  if (raw.zero_content_length !== undefined && (raw.zero_content_length !== true || body)) fail();
  if (raw.empty_response !== undefined && (raw.empty_response !== true || responseVariants.some((v) => v.root))) fail();
  if (raw.continuation_token_only_body !== undefined && (raw.continuation_token_only_body !== true || !responseVariants.some((v) => v.pagination?.tokenBodyMember))) fail();
  if (raw.enforce_artifact_media_types !== undefined && (raw.enforce_artifact_media_types !== true || responseVariants.some((v) => !v.privateArtifactOutput))) fail();

  if (raw.xml_root !== undefined || raw.xml_array_items !== undefined) {
    if (!xmlName(raw.xml_root) || body?.wireFormat !== shared.xml.wire_format) fail();
    for (const [path, tag] of entries(raw.xml_array_items)) {
      if (!xmlName(tag) || requestDescriptorAt(body.members ?? [], path)?.type !== TYPES.array) fail();
    }
  }
  if (raw.response_xml_root !== undefined || raw.response_xml_array_items !== undefined || raw.response_xml_text !== undefined) {
    const variants = responseVariants.filter((v) => v.wireFormat === shared.xml.wire_format);
    if (!xmlName(raw.response_xml_root) || !variants.length) fail();
    for (const variant of variants) {
      if (!variant.root) fail();
      const paths = new Map<string, string>();
      responsePaths(variant.root, paths);
      for (const [path, tag] of entries(raw.response_xml_array_items)) {
        if (!xmlName(tag) || paths.get(path) !== TYPES.array) fail();
      }
      const texts = raw.response_xml_text;
      if (texts !== undefined && (!isPlainJsonArray(texts) || !texts.length || new Set(texts).size !== texts.length || texts.some((path) => typeof path !== "string" || paths.get(path) !== TYPES.string))) fail();
    }
  }
  return raw as Transport;
}
