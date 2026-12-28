import { contractsConfig } from "../contracts/config.js";
import { isOpenObject, type LoadedOperationContract, type ResponseDescriptor, type ResponseMember } from "../contracts/index.js";
import { MEMBER_SEPARATOR, memberPath } from "../shared/addresses.js";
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
const attributePattern = xml.patterns.attribute;
const decimalInteger = pattern(shared.patterns.decimal_integer);
const types = shared.contract.member_types;

interface XmlNode {
  readonly name: string;
  readonly children: XmlNode[];
  readonly attributes: ReadonlyMap<string, string>;
  text: string;
}

const noAttributes: ReadonlyMap<string, string> = new Map();

function attributesOf(token: string): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const match of token.matchAll(pattern(attributePattern))) found.set(match[1]!.split(xml.namespace_separator).at(-1)!, decode(match[2] ?? match[3] ?? ""));
  return found;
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
  const root: XmlNode = { name: "", children: [], attributes: noAttributes, text: "" };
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
      const child: XmlNode = { name: match[1]!, children: [], attributes: attributesOf(token), text: "" };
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

function scalarText(value: string, descriptor: ResponseDescriptor | ResponseMember): unknown {
  if (descriptor.type === types.string || descriptor.type === types.binary) return value;
  if (descriptor.type === types.boolean) {
    if (xml.boolean.true_texts.includes(value)) return true;
    if (xml.boolean.false_texts.includes(value)) return false;
  }
  if (descriptor.type === types.integer && decimalInteger.test(value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number)) return number;
  }
  if (descriptor.type === types.number && value.trim() === value && value !== "" && Number.isFinite(Number(value))) return Number(value);
  throw invalid();
}

function scalar(node: XmlNode, descriptor: ResponseDescriptor | ResponseMember): unknown {
  if (node.children.length) throw invalid();
  return scalarText(node.text, descriptor);
}

function isContainer(descriptor: ResponseDescriptor | ResponseMember): boolean {
  return descriptor.type === types.object || descriptor.type === types.array;
}

function place(target: Record<string, unknown>, segments: readonly string[], value: unknown): void {
  let current = target;
  for (const segment of segments.slice(0, -1)) {
    const next = current[segment];
    if (next === undefined) current = current[segment] = {};
    else if (typeof next === "object" && next !== null && !Array.isArray(next)) current = next as Record<string, unknown>;
    else throw invalid();
  }
  current[segments.at(-1)!] = value;
}

function holderOf(node: XmlNode, segments: readonly string[]): XmlNode | undefined {
  let holder: XmlNode | undefined = node;
  for (const segment of segments.slice(0, -1)) {
    const next: XmlNode[] = holder.children.filter((child) => localName(child) === segment);
    if (next.length > 1) throw invalid();
    holder = next[0];
    if (holder === undefined) return undefined;
  }
  return holder;
}

interface XmlLayout {
  readonly arrays: Readonly<Record<string, string>>;
  readonly texts: ReadonlySet<string>;
}

function openContent(node: XmlNode): unknown {
  if (!node.children.length && (!node.attributes.size || node.text.trim())) return node.text;
  const found = new Map<string, unknown[]>([...node.attributes].map(([name, value]) => [name, [value]]));
  for (const child of node.children) found.set(localName(child), [...found.get(localName(child)) ?? [], openContent(child)]);
  const result = Object.create(null) as Record<string, unknown>;
  for (const [name, values] of found) Object.defineProperty(result, name, { value: values.length === 1 ? values[0] : values, enumerable: true, writable: true, configurable: true });
  return result;
}

function openObject(node: XmlNode): unknown {
  const content = openContent(node);
  return typeof content === "string" && !content.trim() ? {} : content;
}

function convert(node: XmlNode, descriptor: ResponseDescriptor | ResponseMember, layout: XmlLayout, path: string): unknown {
  if (!isContainer(descriptor)) return scalar(node, descriptor);
  if (descriptor.type === types.array) {
    if (!descriptor.items) throw invalid();
    return node.children.map((child) => convert(child, descriptor.items!, layout, path));
  }
  if (isOpenObject(descriptor)) return openObject(node);
  const members = "members" in descriptor ? descriptor.members : undefined;
  const result: Record<string, unknown> = {};
  for (const member of members ?? []) {
    const segments = member.nameSemantics === contractsConfig.grammar.name_semantics.literal ? [member.name] : member.name.split(MEMBER_SEPARATOR);
    const leaf = segments.at(-1)!;
    const memberAddress = childPath(path, member.name);
    const holder = holderOf(node, segments);
    const matching = holder === undefined ? [] : holder.children.filter((child) => localName(child) === leaf);
    if (holder !== undefined && layout.texts.has(memberAddress)) {
      if (holder.children.length) throw invalid();
      place(result, segments, scalarText(holder.text, member));
      continue;
    }
    if (!matching.length) {
      const attribute = isContainer(member) ? undefined : holder?.attributes.get(leaf);
      if (attribute !== undefined) place(result, segments, scalarText(attribute, member));
      else if (member.type === types.array && member.alwaysPresent === true) place(result, segments, []);
      continue;
    }
    if (member.type === types.array) {
      if (!member.items) throw invalid();
      let items = matching;
      const itemName = layout.arrays[memberAddress];
      if (itemName !== undefined) {
        if (matching.length !== 1) throw invalid();
        items = matching[0]!.children.filter((child) => localName(child) === itemName);
      } else if (matching.length === 1 && member.items.type === types.object) {
        const expected = new Set(member.items.members?.map((item) => item.name.split(MEMBER_SEPARATOR)[0]!) ?? []);
        const wrapper = matching[0]!;
        if (wrapper.children.length && wrapper.children.every((child) => !expected.has(localName(child)))) items = wrapper.children;
      }
      place(result, segments, items.map((item) => convert(item, member.items!, layout, memberAddress)));
    } else {
      if (matching.length !== 1) throw invalid();
      place(result, segments, convert(matching[0]!, member, layout, memberAddress));
    }
  }
  return result;
}

export function decodeXmlResponse(text: string, descriptor: ResponseDescriptor, maxDepth: number, policy?: LoadedOperationContract["transport"]): unknown {
  const root = parse(text, maxDepth);
  if (typeof policy?.response_xml_root === "string" && localName(root) !== policy.response_xml_root) throw invalid();
  return convert(root, descriptor, { arrays: policy?.response_xml_array_items ?? {}, texts: new Set(policy?.response_xml_text) }, "");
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
