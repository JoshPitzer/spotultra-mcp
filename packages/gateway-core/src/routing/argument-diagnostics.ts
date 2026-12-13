import type { ErrorObject } from "ajv";
import { canonicalJson, isObject } from "../contracts/json.js";
import type { JsonObject, JsonValue } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { escapePointerSegment } from "./json-pointer.js";

const settings = routingConfig.tools.argument_diagnostics;
const { pointer, notes, fields, columns, prefixes } = settings;
const fieldNames: Readonly<Record<string, string>> = fields;
const referenceColumns = new Set(settings.references.map((name) => fieldNames[name]));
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
  readonly note: (text: string) => string;
  readonly mark: (field: string) => void;
  readonly toJson: (details: JsonObject) => JsonObject;
}

function columnsOf(names: readonly string[]): readonly string[] {
  return names.map((name) => fieldNames[name]!);
}

function table(entries: readonly JsonObject[], names: readonly string[]): JsonObject | undefined {
  if (entries.length === 0) return undefined;
  const shown = columnsOf(names).filter((name) => entries.some((entry) => entry[name] !== undefined));
  return { [fields.columns]: shown, [fields.rows]: entries.map((entry) => shown.map((name) => entry[name] ?? null)) };
}

function same(left: unknown, right: unknown): boolean {
  return left !== undefined && right !== undefined && canonicalJson(left as JsonValue) === canonicalJson(right as JsonValue);
}

function pointerTo(container: JsonValue, target: string, at = ""): string | undefined {
  const entries: readonly (readonly [string, JsonValue])[] = Array.isArray(container) ? container.map((entry, index) => [String(index), entry] as const) : isObject(container) ? Object.entries(container) : [];
  for (const [name, entry] of entries) {
    const path = at + pointer.separator + escapePointerSegment(name);
    if ((Array.isArray(entry) || isObject(entry)) && canonicalJson(entry) === target) return path;
    const inner = pointerTo(entry, target, path);
    if (inner !== undefined) return inner;
  }
  return undefined;
}

function partReferences(values: readonly JsonValue[]): { readonly references: readonly string[]; readonly parts: JsonObject } {
  const sizes = values.map((value) => canonicalJson(value));
  const order = values.map((_, index) => index).sort((left, right) => sizes[right]!.length - sizes[left]!.length);
  const within = new Map<number, { readonly container: number; readonly path: string }>();
  const kept: number[] = [];
  for (const index of order) {
    const value = values[index]!;
    const found = Array.isArray(value) || isObject(value) ? kept.map((container) => ({ container, path: pointerTo(values[container]!, sizes[index]!) })).find((entry) => entry.path !== undefined) : undefined;
    if (found === undefined) kept.push(index);
    else within.set(index, { container: found.container, path: found.path! });
  }
  const shown = kept.sort((left, right) => left - right);
  const keys = new Map(shown.map((index, position) => [index, prefixes.schema_parts + String(position + 1)]));
  return {
    references: values.map((_, index) => { const inside = within.get(index); return inside === undefined ? keys.get(index)! : keys.get(inside.container)! + inside.path; }),
    parts: Object.fromEntries(shown.map((index) => [keys.get(index)!, values[index]!])),
  };
}

function rewritten(value: JsonValue, references: readonly string[]): JsonValue {
  if (Array.isArray(value)) return value.map((entry) => rewritten(entry, references));
  if (!isObject(value)) return value;
  const names = value[fields.columns];
  const rows = value[fields.rows];
  if (Array.isArray(names) && Array.isArray(rows)) {
    return { ...value, [fields.rows]: rows.map((row) => Array.isArray(row) ? row.map((cell, index) => referenceColumns.has(String(names[index])) && typeof cell === "number" ? references[cell]! : rewritten(cell, references)) : row) };
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, rewritten(entry, references)]));
}

function createLookup(): Lookup {
  const partKeys = new Map<string, number>();
  const partValues: JsonValue[] = [];
  const noteKeys = new Map<string, string>();
  const marks = new Set<string>();
  return {
    part(value) {
      const identity = canonicalJson(value);
      const known = partKeys.get(identity);
      if (known !== undefined) return known;
      partValues.push(value);
      partKeys.set(identity, partValues.length - 1);
      return partValues.length - 1;
    },
    note(text) {
      const key = noteKeys.get(text) ?? prefixes.notes + String(noteKeys.size + 1);
      noteKeys.set(text, key);
      return key;
    },
    mark: (field) => { marks.add(field); },
    toJson(details) {
      const { references, parts } = partReferences(partValues);
      return {
        ...rewritten(details, references) as JsonObject,
        ...(partValues.length === 0 ? {} : { [fields.schema_parts]: parts }),
        ...(noteKeys.size === 0 ? {} : { [fields.notes]: Object.fromEntries([...noteKeys].map(([text, key]) => [key, text])) }),
        ...(marks.has(fields.path_note) ? { [fields.path_note]: notes.undeclared_path } : {}),
        ...(marks.has(fields.violations_note) ? { [fields.violations_note]: notes.cut } : {}),
      };
    },
  };
}

function caseVariant(root: JsonObject, located: Located, member: string | undefined): boolean {
  if (member === undefined || located.undeclared || !isObject(located.data)) return false;
  const declared = declaredNames(root, located.schema);
  const folded = member.toLowerCase();
  return Object.keys(located.data).some((key) => key !== member && !declared.has(key) && key.toLowerCase() === folded);
}

function namedByAccepts(accepts: JsonObject | undefined, names: ReadonlySet<string>): boolean {
  if (accepts === undefined) return false;
  const properties = accepts.properties;
  return same(isObject(properties) ? Object.keys(properties).sort() : [], [...names].sort());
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
  if (located.undeclared) lookup.mark(fields.path_note);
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
      ...(withheld.length && !namedByAccepts(shown, declaredNames(root, located.schema)) ? { [fields.members]: lookup.part([...declaredNames(root, located.schema)]) } : {}),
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
  if (omitted > 0) lookup.mark(fields.violations_note);
  const plain = table(shown.filter((found) => !found.alternative).map((found) => found.entry), columns.violations);
  const choices = table(shown.filter((found) => found.alternative).map((found) => found.entry), columns.alternatives);
  return {
    ...(plain === undefined ? {} : { [fields.violations]: plain }),
    ...(choices === undefined ? {} : { [fields.alternatives]: choices }),
    ...(omitted > 0 ? { [fields.violations_omitted]: omitted } : {}),
  };
}

export function diagnosedMessage(message: string): string {
  return message + settings.sentence_separator + settings.references_note;
}

export function argumentDiagnostics(root: JsonObject, input: JsonObject, errors: readonly ErrorObject[]): JsonObject {
  const lookup = createLookup();
  return lookup.toJson(level(grouped(errors), root, input, lookup));
}
