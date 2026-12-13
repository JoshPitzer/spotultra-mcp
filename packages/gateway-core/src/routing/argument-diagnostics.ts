import type { ErrorObject } from "ajv";
import { canonicalJson, isObject } from "../contracts/json.js";
import type { JsonObject, JsonValue } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { escapePointerSegment } from "./json-pointer.js";

const settings = routingConfig.tools.argument_diagnostics;
const { pointer, notes, fields, columns } = settings;
const alternatives = new Set<string>(settings.alternative_keywords);
const memberParameters = new Set<string>(settings.member_parameters);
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

interface Lookup {
  readonly part: (value: JsonValue) => number;
  readonly note: (text: string) => number;
  readonly toJson: () => JsonObject;
}

function keyed(): { readonly key: (value: JsonValue) => number; readonly entries: () => JsonObject | undefined } {
  const keys = new Map<string, number>();
  const values: JsonValue[] = [];
  return {
    key(value) {
      const identity = canonicalJson(value);
      const known = keys.get(identity);
      if (known !== undefined) return known;
      values.push(value);
      keys.set(identity, values.length);
      return values.length;
    },
    entries: () => values.length === 0 ? undefined : Object.fromEntries(values.map((value, index) => [String(index + 1), value])),
  };
}

function createLookup(): Lookup {
  const parts = keyed();
  const texts = keyed();
  return {
    part: parts.key,
    note: texts.key,
    toJson: () => Object.fromEntries([[fields.schema_parts, parts.entries()], [fields.notes, texts.entries()]].filter(([, entries]) => entries !== undefined)),
  };
}

function table(entries: readonly JsonObject[], names: readonly string[]): JsonObject | undefined {
  if (entries.length === 0) return undefined;
  const shown = names.filter((name) => entries.some((entry) => entry[name] !== undefined));
  return { [fields.columns]: shown, [fields.rows]: entries.map((entry) => shown.map((name) => entry[name] ?? null)) };
}

function same(left: unknown, right: unknown): boolean {
  return left !== undefined && right !== undefined && canonicalJson(left as JsonValue) === canonicalJson(right as JsonValue);
}

function caseVariant(root: JsonObject, located: Located, member: string | undefined): boolean {
  if (member === undefined || located.undeclared || !isObject(located.data)) return false;
  const declared = declaredNames(root, located.schema);
  const folded = member.toLowerCase();
  return Object.keys(located.data).some((key) => key !== member && !declared.has(key) && key.toLowerCase() === folded);
}

function shownParams(error: ErrorObject, alternative: boolean): JsonObject | undefined {
  const restated = (name: string, value: unknown): boolean => Object.hasOwn(suppliedParameters, name) || memberParameters.has(name) || same(value, error.schema)
    || alternative && name === settings.passing_parameter && !Array.isArray(value);
  const kept = Object.entries(error.params).filter(([name, value]) => !restated(name, value));
  return kept.length === 0 ? undefined : Object.fromEntries(kept) as JsonObject;
}

interface Violation {
  readonly alternative: boolean;
  readonly entry: JsonObject;
}

function violation(node: ErrorNode, located: Located, root: JsonObject, input: JsonObject, lookup: Lookup): Violation {
  const { error } = node;
  const member = memberOf(error);
  const path = member === undefined ? located.path : located.path + pointer.separator + escapePointerSegment(member);
  if (located.undeclared) lookup.note(notes.undeclared_path);
  const alternative = alternatives.has(error.keyword) && Array.isArray(error.schema);
  const params = shownParams(error, alternative);
  const base: JsonObject = { [fields.path]: path, [fields.rule]: error.keyword, ...(params === undefined ? {} : { [fields.params]: params }) };
  if (alternative) {
    const branches = error.schema as JsonValue[];
    const declared = new Set([located.schema, ...branches].flatMap((branch) => [...declaredNames(root, branch)]));
    const keys = isObject(located.data) ? Object.keys(located.data) : [];
    const undeclared = keys.filter((key) => !declared.has(key)).length;
    const branchOf = (entry: ErrorNode): string => entry.error.schemaPath.slice(error.schemaPath.length + pointer.separator.length).split(pointer.separator)[0]!;
    const forms = table(branches.map((branch, index) => ({
      [fields.schema]: lookup.part(branch),
      ...level(node.children.filter((entry) => branchOf(entry) === String(index)), root, input, lookup),
    })), columns.branches);
    return {
      alternative,
      entry: {
        ...base,
        [fields.note]: lookup.note(Array.isArray(error.params[settings.passing_parameter]) ? notes.several : notes.none),
        ...(isObject(located.data) ? { [fields.supplied]: keys.filter((key) => declared.has(key)) } : {}),
        ...(undeclared > 0 ? { [fields.supplied_undeclared]: undeclared } : {}),
        ...(forms === undefined ? {} : { [fields.branches]: forms }),
      },
    };
  }
  const parent = resolved(root, error.parentSchema);
  const accepts = member === undefined
    ? located.path === "" ? undefined : parent
    : resolved(root, own(parent?.properties, member)) ?? child(root, located.schema, located.data, member).schema;
  const shown = accepts === undefined || accepts === root ? undefined : accepts;
  const stated = shown !== undefined && Object.hasOwn(shown, error.keyword) && same(shown[error.keyword], error.schema);
  const withheld = Object.keys(error.params).filter((name) => Object.hasOwn(suppliedParameters, name)).map((name) => noteTexts[suppliedParameters[name]!]!);
  const flagged = withheld.length ? withheld[0]! : caseVariant(root, located, member) ? notes.case_variant : undefined;
  return {
    alternative,
    entry: {
      ...base,
      ...(stated || error.schema === undefined ? {} : { [fields.constraint]: lookup.part(error.schema as JsonValue) }),
      ...(shown === undefined ? {} : { [fields.accepts]: lookup.part(shown) }),
      ...(flagged === undefined ? {} : { [fields.note]: lookup.note(flagged) }),
      ...(withheld.length ? { [fields.members]: lookup.part([...declaredNames(root, located.schema)]) } : {}),
    },
  };
}

function level(nodes: readonly ErrorNode[], root: JsonObject, input: JsonObject, lookup: Lookup): JsonObject {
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
    const found = violation(node, located, root, input, lookup);
    return count > 1 ? { ...found, entry: { ...found.entry, [fields.occurrences]: count } } : found;
  });
  if (omitted > 0) lookup.note(notes.cut);
  const plain = table(shown.filter((found) => !found.alternative).map((found) => found.entry), columns.violations);
  const choices = table(shown.filter((found) => found.alternative).map((found) => found.entry), columns.alternatives);
  return {
    ...(plain === undefined ? {} : { [fields.violations]: plain }),
    ...(choices === undefined ? {} : { [fields.alternatives]: choices }),
    ...(omitted > 0 ? { [fields.violations_omitted]: omitted } : {}),
  };
}

export function argumentDiagnostics(root: JsonObject, input: JsonObject, errors: readonly ErrorObject[]): JsonObject {
  const lookup = createLookup();
  return { ...level(grouped(errors), root, input, lookup), ...lookup.toJson() };
}
