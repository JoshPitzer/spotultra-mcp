import type { ErrorObject } from "ajv";
import { isObject } from "../contracts/json.js";
import type { JsonObject, JsonValue } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { escapePointerSegment } from "./json-pointer.js";

const settings = routingConfig.tools.argument_diagnostics;
const { pointer, notes } = settings;
const alternatives = new Set<string>(settings.alternative_keywords);
const suppliedParameters: Readonly<Record<string, string>> = settings.supplied_parameters;
const noteTexts: Readonly<Record<string, string>> = notes;

interface Located {
  readonly path: string;
  readonly schema: JsonObject | undefined;
  readonly data: unknown;
  readonly undeclared: boolean;
}

function unescaped(segment: string): string {
  return pointer.escapes.toReversed().reduce((text, [from, to]) => text.replaceAll(to!, from!), segment);
}

function segmentsOf(path: string): readonly string[] {
  return path.split(pointer.separator).slice(1).map(unescaped);
}

function anchored(node: unknown, name: string): JsonObject | undefined {
  if (Array.isArray(node)) return node.map((entry) => anchored(entry, name)).find(isObject);
  if (!isObject(node)) return undefined;
  if (node.$anchor === name) return node as JsonObject;
  return Object.values(node).map((entry) => anchored(entry, name)).find(isObject);
}

function pointed(root: JsonObject, reference: string): unknown {
  const { root: whole, pointer_prefix: prefix } = settings.local_reference;
  if (!reference.startsWith(whole)) return undefined;
  if (reference !== whole && !reference.startsWith(prefix)) return anchored(root, reference.slice(whole.length));
  const step = (at: unknown, segment: string): unknown => (isObject(at) || Array.isArray(at)) && Object.hasOwn(at, segment) ? (at as Record<string, unknown>)[segment] : undefined;
  return segmentsOf(reference.slice(whole.length)).reduce<unknown>(step, root);
}

function resolved(root: JsonObject, node: unknown): JsonObject | undefined {
  let current = node;
  const seen = new Set<string>();
  while (isObject(current) && typeof current.$ref === "string" && !seen.has(current.$ref)) {
    seen.add(current.$ref);
    current = pointed(root, current.$ref);
  }
  return isObject(current) ? current as JsonObject : undefined;
}

const variantCache = new WeakMap<object, readonly JsonObject[]>();
const nameCache = new WeakMap<object, ReadonlySet<string>>();
const patternCache = new Map<string, RegExp>();

function variants(root: JsonObject, schema: unknown): readonly JsonObject[] {
  if (!isObject(schema)) return [];
  const cached = variantCache.get(schema);
  if (cached !== undefined) return cached;
  const found: JsonObject[] = [];
  const visit = (node: unknown): void => {
    const current = resolved(root, node);
    if (current === undefined || found.includes(current)) return;
    found.push(current);
    for (const keyword of settings.composition_keywords) {
      const part = current[keyword];
      if (Array.isArray(part)) part.forEach(visit);
      else visit(part);
    }
    for (const keyword of settings.dependent_keywords) {
      const map = current[keyword];
      if (isObject(map)) Object.values(map).filter(isObject).forEach(visit);
    }
  };
  visit(schema);
  variantCache.set(schema, found);
  return found;
}

function own(container: unknown, name: string): unknown {
  return isObject(container) && Object.hasOwn(container, name) ? container[name] : undefined;
}

function texts(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : typeof value === "string" ? [value] : [];
}

function declaredNames(root: JsonObject, schema: unknown): ReadonlySet<string> {
  if (!isObject(schema)) return new Set();
  const cached = nameCache.get(schema);
  if (cached !== undefined) return cached;
  const names = new Set(variants(root, schema).flatMap((node) => [
    ...(isObject(node.properties) ? Object.keys(node.properties) : []),
    ...texts(node.required),
    ...settings.dependent_keywords.flatMap((keyword) => isObject(node[keyword]) ? Object.entries(node[keyword]).flatMap(([name, value]) => [name, ...texts(value)]) : []),
    ...settings.name_rule_keywords.flatMap((keyword) => {
      const rule = resolved(root, node[keyword]);
      return rule === undefined ? [] : [...texts(rule.enum), ...texts(rule.const)];
    }),
  ]));
  nameCache.set(schema, names);
  return names;
}

function matchesPattern(source: string, segment: string): boolean {
  const known = patternCache.get(source) ?? new RegExp(source, settings.pattern_flags);
  patternCache.set(source, known);
  return known.test(segment);
}

function child(root: JsonObject, schema: JsonObject | undefined, data: unknown, segment: string): { readonly schema: JsonObject | undefined; readonly declared: boolean } {
  const nodes = variants(root, schema);
  if (Array.isArray(data)) {
    const index = Number(segment);
    const positional = nodes.map((node) => Array.isArray(node.prefixItems) ? node.prefixItems[index] : Array.isArray(node.items) ? node.items[index] : undefined).find(isObject);
    return { schema: resolved(root, positional ?? nodes.map((node) => node.items).find(isObject)), declared: true };
  }
  const property = nodes.map((node) => own(node.properties, segment)).find(isObject);
  const patterned = nodes.flatMap((node) => isObject(node.patternProperties) ? Object.entries(node.patternProperties) : [])
    .find(([source]) => matchesPattern(source, segment))?.[1];
  const additional = nodes.map((node) => node.additionalProperties).find(isObject);
  return { schema: resolved(root, property ?? patterned ?? additional), declared: declaredNames(root, schema).has(segment) };
}

function locate(root: JsonObject, input: JsonObject, instancePath: string): Located {
  let located: Located = { path: "", schema: root, data: input, undeclared: false };
  for (const segment of segmentsOf(instancePath)) {
    const next = child(root, located.schema, located.data, segment);
    const data = isObject(located.data) || Array.isArray(located.data) ? (located.data as Record<string, unknown>)[segment] : undefined;
    located = {
      path: located.path + pointer.separator + (next.declared ? escapePointerSegment(segment) : settings.undeclared_segment),
      schema: next.schema,
      data,
      undeclared: located.undeclared || !next.declared,
    };
  }
  return located;
}

interface ErrorNode {
  readonly error: ErrorObject;
  readonly children: readonly ErrorNode[];
}

function within(error: ErrorObject, owner: ErrorObject): boolean {
  return error.schemaPath.startsWith(owner.schemaPath + pointer.separator) && error.instancePath.startsWith(owner.instancePath);
}

function grouped(errors: readonly ErrorObject[]): readonly ErrorNode[] {
  const stack: ErrorNode[] = [];
  for (const error of errors) {
    const owned: ErrorNode[] = [];
    if (alternatives.has(error.keyword)) while (stack.length > 0 && within(stack.at(-1)!.error, error)) owned.push(stack.pop()!);
    stack.push({ error, children: owned.reverse() });
  }
  return stack;
}

function memberOf(error: ErrorObject): string | undefined {
  return settings.member_parameters.map((name) => error.params[name]).find((value) => typeof value === "string") as string | undefined;
}

function caseVariant(root: JsonObject, located: Located, member: string | undefined): JsonObject {
  if (member === undefined || located.undeclared || !isObject(located.data)) return {};
  const declared = declaredNames(root, located.schema);
  const folded = member.toLowerCase();
  const matched = Object.keys(located.data).some((key) => key !== member && !declared.has(key) && key.toLowerCase() === folded);
  return matched ? { note: notes.case_variant, [settings.case_variant_field]: member } : {};
}

function violation(node: ErrorNode, located: Located, root: JsonObject, input: JsonObject): JsonObject {
  const { error } = node;
  const member = memberOf(error);
  const path = member === undefined ? located.path : located.path + pointer.separator + escapePointerSegment(member);
  const params = Object.fromEntries(Object.entries(error.params).filter(([name]) => !Object.hasOwn(suppliedParameters, name))) as JsonObject;
  const withheld = Object.keys(error.params).filter((name) => Object.hasOwn(suppliedParameters, name)).map((name) => noteTexts[suppliedParameters[name]!]!);
  const base: JsonObject = {
    path,
    rule: error.keyword,
    ...(error.message === undefined ? {} : { message: error.message }),
    params,
    ...(located.undeclared ? { path_note: notes.undeclared_path } : {}),
  };
  if (alternatives.has(error.keyword) && Array.isArray(error.schema)) {
    const branches = error.schema as JsonValue[];
    const declared = new Set([located.schema, ...branches].flatMap((branch) => [...declaredNames(root, branch)]));
    const keys = isObject(located.data) ? Object.keys(located.data) : [];
    const undeclared = keys.filter((key) => !declared.has(key)).length;
    const branchOf = (entry: ErrorNode): string => entry.error.schemaPath.slice(error.schemaPath.length + pointer.separator.length).split(pointer.separator)[0]!;
    return {
      ...base,
      note: Array.isArray(error.params[settings.passing_parameter]) ? notes.several : notes.none,
      ...(isObject(located.data) ? { supplied: keys.filter((key) => declared.has(key)) } : {}),
      ...(undeclared > 0 ? { supplied_undeclared: undeclared } : {}),
      alternatives: branches.map((branch, index) => ({
        schema: branch,
        ...violations(node.children.filter((entry) => branchOf(entry) === String(index)), root, input),
      })),
    };
  }
  const parent = resolved(root, error.parentSchema);
  const accepts = member === undefined
    ? located.path === "" ? undefined : parent
    : resolved(root, own(parent?.properties, member)) ?? child(root, located.schema, located.data, member).schema;
  return {
    ...base,
    constraint: error.schema as JsonValue,
    ...(accepts === undefined || accepts === root ? {} : { accepts }),
    ...(withheld.length ? { note: withheld[0]!, members: [...declaredNames(root, located.schema)] } : caseVariant(root, located, member)),
  };
}

function violations(nodes: readonly ErrorNode[], root: JsonObject, input: JsonObject): JsonObject {
  const listed = new Map<unknown, { readonly node: ErrorNode; readonly located: Located; count: number }>();
  let omitted = 0;
  for (const node of nodes) {
    const located = locate(root, input, node.error.instancePath);
    const key = alternatives.has(node.error.keyword) ? node : JSON.stringify([located.path, node.error.schemaPath, memberOf(node.error)]);
    const known = listed.get(key);
    if (known !== undefined) known.count += 1;
    else if (listed.size < settings.max_violations) listed.set(key, { node, located, count: 1 });
    else omitted += 1;
  }
  const shown = [...listed.values()].map(({ node, located, count }) => {
    const entry = violation(node, located, root, input);
    return count > 1 ? { ...entry, occurrences: count } : entry;
  });
  return { violations: shown, ...(omitted > 0 ? { violations_omitted: omitted, violations_note: notes.cut } : {}) };
}

export function argumentDiagnostics(tool: string, root: JsonObject, input: JsonObject, errors: readonly ErrorObject[]): JsonObject {
  return { tool, ...violations(grouped(errors), root, input) };
}
