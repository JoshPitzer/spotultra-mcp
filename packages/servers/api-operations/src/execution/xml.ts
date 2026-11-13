import type { ResponseDescriptor, ResponseMember } from "../contracts/index.js";
import { memberPath } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";

const codes = executionConfig.codes;
const xml = executionConfig.xml;
const markup = shared.xml.markup;
const reference = xml.character_reference;
const entities: Readonly<Record<string, string>> = shared.xml.entities;
const entityReference = pattern(xml.patterns.entity_reference);
const forbiddenDeclaration = pattern(xml.patterns.forbidden_declaration);
const tokenPattern = pattern(xml.patterns.token);
const startTag = pattern(xml.patterns.start_tag);
const decimalInteger = pattern(shared.patterns.decimal_integer);

interface XmlNode {
  readonly name: string;
  readonly children: XmlNode[];
  text: string;
}

function invalid(): OperationExecutorError {
  return new OperationExecutorError(codes.api_response_invalid);
}

function decode(text: string): string {
  return text.replace(entityReference, (_match, token: string) => {
    if (Object.hasOwn(entities, token)) return entities[token]!;
    const code = token.toLowerCase().startsWith(reference.hex_prefix) ? Number.parseInt(token.slice(reference.hex_prefix.length), reference.hex_radix) : Number.parseInt(token.slice(reference.decimal_prefix.length), reference.decimal_radix);
    if (!Number.isSafeInteger(code) || code < 0 || code > reference.max_code_point || code >= reference.surrogate_first && code <= reference.surrogate_last) throw invalid();
    return String.fromCodePoint(code);
  });
}

function parse(text: string, maxDepth: number): XmlNode {
  if (forbiddenDeclaration.test(text)) throw invalid();
  const tokens = text.match(tokenPattern) ?? [];
  const root: XmlNode = { name: "", children: [], text: "" };
  const stack = [root];
  for (const token of tokens) {
    if (token.startsWith(markup.processing_instruction_open) || token.startsWith(markup.comment_open)) continue;
    const node = stack.at(-1)!;
    if (token.startsWith(markup.cdata_open)) { node.text += token.slice(markup.cdata_open.length, -markup.cdata_close.length); continue; }
    if (token.startsWith(markup.end_tag_open)) {
      const name = token.slice(markup.end_tag_open.length, -markup.tag_close.length).trim();
      if (stack.length <= 1 || node.name !== name) throw invalid();
      stack.pop();
    } else if (token.startsWith(markup.tag_open)) {
      const match = startTag.exec(token);
      if (!match || stack.length > maxDepth) throw invalid();
      const child: XmlNode = { name: match[1]!, children: [], text: "" };
      node.children.push(child);
      if (!token.endsWith(markup.empty_tag_close)) stack.push(child);
    } else node.text += decode(token);
  }
  if (stack.length !== 1 || root.children.length !== 1 || root.text.trim()) throw invalid();
  return root.children[0]!;
}

function localName(node: XmlNode): string {
  return node.name.split(xml.namespace_separator).at(-1)!;
}

function childPath(path: string, name: string): string {
  return path ? memberPath(path, name) : name;
}

function scalar(node: XmlNode, descriptor: ResponseDescriptor | ResponseMember): unknown {
  const value = node.text;
  if (node.children.length) throw invalid();
  if (descriptor.type === "string" || descriptor.type === "binary") return value;
  if (descriptor.type === "boolean") {
    if (xml.boolean.true_texts.includes(value)) return true;
    if (xml.boolean.false_texts.includes(value)) return false;
  }
  if (descriptor.type === "integer" && decimalInteger.test(value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number)) return number;
  }
  if (descriptor.type === "number" && value.trim() === value && value !== "" && Number.isFinite(Number(value))) return Number(value);
  throw invalid();
}

function convert(node: XmlNode, descriptor: ResponseDescriptor | ResponseMember, arrays: Readonly<Record<string, string>>, path: string): unknown {
  if (descriptor.type !== "object" && descriptor.type !== "array") return scalar(node, descriptor);
  if (descriptor.type === "array") {
    if (!descriptor.items) throw invalid();
    return node.children.map((child) => convert(child, descriptor.items!, arrays, path));
  }
  const members = "members" in descriptor ? descriptor.members : undefined;
  const result: Record<string, unknown> = {};
  for (const member of members ?? []) {
    const matching = node.children.filter((child) => localName(child) === member.name);
    if (!matching.length) {
      if (member.type === "array" && member.alwaysPresent === true) result[member.name] = [];
      continue;
    }
    if (member.type === "array") {
      if (!member.items) throw invalid();
      let items = matching;
      const memberAddress = childPath(path, member.name);
      const itemName = arrays[memberAddress];
      if (itemName !== undefined) {
        if (matching.length !== 1) throw invalid();
        items = matching[0]!.children.filter((child) => localName(child) === itemName);
      } else if (matching.length === 1 && member.items.type === "object") {
        const expected = new Set(member.items.members?.map((item) => item.name) ?? []);
        const wrapper = matching[0]!;
        if (wrapper.children.length && wrapper.children.every((child) => !expected.has(localName(child)))) items = wrapper.children;
      }
      result[member.name] = items.map((item) => convert(item, member.items!, arrays, memberAddress));
    } else {
      if (matching.length !== 1) throw invalid();
      result[member.name] = convert(matching[0]!, member, arrays, childPath(path, member.name));
    }
  }
  return result;
}

export function decodeXmlResponse(text: string, descriptor: ResponseDescriptor, maxDepth: number, policy?: Readonly<Record<string, unknown>>): unknown {
  const root = parse(text, maxDepth);
  if (typeof policy?.response_xml_root === "string" && localName(root) !== policy.response_xml_root) throw invalid();
  const arrays = policy?.response_xml_array_items;
  const mapping: Record<string, string> = {};
  if (arrays !== null && typeof arrays === "object" && !Array.isArray(arrays)) {
    for (const [path, name] of Object.entries(arrays)) {
      if (typeof name !== "string") throw new OperationExecutorError(codes.wire_policy_invalid);
      mapping[path] = name;
    }
  }
  return convert(root, descriptor, mapping, "");
}

function record(node: XmlNode): unknown {
  if (!node.children.length) return node.text;
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const child of node.children) Object.defineProperty(result, localName(child), { value: record(child), enumerable: true, writable: true, configurable: true });
  return result;
}

export function xmlRecord(text: string, maxDepth: number): unknown {
  return record(parse(text, maxDepth));
}
