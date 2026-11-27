import type { ErrorObject } from "ajv";
import { isObject } from "../contracts/json.js";
import type { JsonObject, JsonValue } from "../contracts/types.js";
import { routingConfig } from "./config.js";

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

function escaped(name: string): string {
  return pointer.escapes.reduce((text, [from, to]) => text.replaceAll(from!, to!), name);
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

function variants(root: JsonObject, schema: unknown): readonly JsonObject[] {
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
  };
  visit(schema);
  return found;
}

function own(container: unknown, name: string): unknown {
  return isObject(container) && Object.hasOwn(container, name) ? container[name] : undefined;
}

function declaredNames(root: JsonObject, schema: unknown): string[] {
  const names = variants(root, schema).flatMap((node) => [
    ...(isObject(node.properties) ? Object.keys(node.properties) : []),
    ...(Array.isArray(node.required) ? node.required.filter((name): name is string => typeof name === "string") : []),
  ]);
  return [...new Set(names)];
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
    .find(([source]) => new RegExp(source, settings.pattern_flags).test(segment))?.[1];
  const additional = nodes.map((node) => node.additionalProperties).find(isObject);
  return { schema: resolved(root, property ?? patterned ?? additional), declared: declaredNames(root, schema).includes(segment) };
}

function locate(root: JsonObject, input: JsonObject, instancePath: string): Located {
  let located: Located = { path: "", schema: root, data: input, undeclared: false };
  for (const segment of segmentsOf(instancePath)) {
    const next = child(root, located.schema, located.data, segment);
    const data = isObject(located.data) || Array.isArray(located.data) ? (located.data as Record<string, unknown>)[segment] : undefined;
    located = {
      path: located.path + pointer.separator + (next.declared ? escaped(segment) : settings.undeclared_segment),
      schema: next.schema,
      data,
      undeclared: located.undeclared || !next.declared,
    };
  }
  return located;
}

function within(error: ErrorObject, owner: ErrorObject): boolean {
  return error !== owner && alternatives.has(owner.keyword) && error.schemaPath.startsWith(owner.schemaPath + pointer.separator);
}

function violation(error: ErrorObject, errors: readonly ErrorObject[], root: JsonObject, input: JsonObject): JsonObject {
  const located = locate(root, input, error.instancePath);
  const member = settings.member_parameters.map((name) => error.params[name]).find((value) => typeof value === "string") as string | undefined;
  const path = member === undefined ? located.path : located.path + pointer.separator + escaped(member);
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
    const declared = new Set([located.schema, ...branches].flatMap((branch) => declaredNames(root, branch as JsonObject)));
    const keys = isObject(located.data) ? Object.keys(located.data) : [];
    const undeclared = keys.filter((key) => !declared.has(key)).length;
    return {
      ...base,
      note: Array.isArray(error.params[settings.passing_parameter]) ? notes.several : notes.none,
      ...(isObject(located.data) ? { supplied: keys.filter((key) => declared.has(key)) } : {}),
      ...(undeclared > 0 ? { supplied_undeclared: undeclared } : {}),
      alternatives: branches.map((branch, index) => ({
        schema: branch,
        ...violations(errors.filter((entry) => entry.schemaPath.startsWith(error.schemaPath + pointer.separator + String(index) + pointer.separator)), root, input),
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
    ...(withheld.length ? { note: withheld[0]!, members: declaredNames(root, located.schema) } : {}),
  };
}

function violations(errors: readonly ErrorObject[], root: JsonObject, input: JsonObject): JsonObject {
  const top = errors.filter((error) => !errors.some((owner) => within(error, owner)));
  const merged = new Map<string, { readonly violation: JsonObject; count: number }>();
  for (const error of top) {
    const entry = violation(error, errors, root, input);
    const key = JSON.stringify(entry);
    const known = merged.get(key);
    if (known === undefined) merged.set(key, { violation: entry, count: 1 });
    else known.count += 1;
  }
  const distinct = [...merged.values()].map(({ violation: entry, count }) => count > 1 ? { ...entry, occurrences: count } : entry);
  const shown = distinct.slice(0, settings.max_violations);
  return { violations: shown, ...(distinct.length > shown.length ? { violations_omitted: distinct.length - shown.length } : {}) };
}

export function argumentDiagnostics(tool: string, root: JsonObject, input: JsonObject, errors: readonly ErrorObject[]): JsonObject {
  return { tool, ...violations(errors, root, input) };
}
