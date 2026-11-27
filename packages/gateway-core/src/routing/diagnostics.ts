import type { ErrorObject } from "ajv";
import { isObject } from "../contracts/json.js";
import type { JsonObject, JsonValue } from "../contracts/types.js";
import { routingConfig } from "./config.js";

const { alternative_keywords: alternativeKeywords, passing_parameter: passing, member_parameters: memberParameters, pointer, max_violations: maxViolations, notes } = routingConfig.tools.diagnostics;
const alternatives = new Set<string>(alternativeKeywords);

function escaped(name: string): string {
  return pointer.escapes.reduce((text, [from, to]) => text.replaceAll(from!, to!), name);
}

function unescaped(segment: string): string {
  return pointer.escapes.toReversed().reduce((text, [from, to]) => text.replaceAll(to!, from!), segment);
}

function memberSchema(schema: unknown, name: string): JsonObject | undefined {
  if (!isObject(schema)) return undefined;
  if (isObject(schema.properties) && isObject(schema.properties[name])) return schema.properties[name] as JsonObject;
  if (isObject(schema.items)) return schema.items as JsonObject;
  return undefined;
}

function schemaAt(root: JsonObject, path: string): JsonObject | undefined {
  let node: JsonObject | undefined = root;
  for (const segment of path.split(pointer.separator).slice(1).map(unescaped)) node = memberSchema(node, segment);
  return node;
}

function within(error: ErrorObject, owner: ErrorObject): boolean {
  return error !== owner && alternatives.has(owner.keyword) && error.schemaPath.startsWith(owner.schemaPath + pointer.separator);
}

function violation(error: ErrorObject, errors: readonly ErrorObject[], root: JsonObject): JsonObject {
  const member = memberParameters.map((name) => error.params[name]).find((value) => typeof value === "string") as string | undefined;
  const path = member === undefined ? error.instancePath : error.instancePath + pointer.separator + escaped(member);
  const base: JsonObject = { path, rule: error.keyword, ...(error.message === undefined ? {} : { message: error.message }), params: error.params as JsonObject };
  if (alternatives.has(error.keyword) && Array.isArray(error.schema)) {
    return {
      ...base,
      note: Array.isArray(error.params[passing]) ? notes.several : notes.none,
      ...(isObject(error.data) ? { supplied: Object.keys(error.data) } : {}),
      alternatives: (error.schema as JsonValue[]).map((branch, index) => ({
        schema: branch,
        ...violations(errors.filter((entry) => entry.schemaPath.startsWith(error.schemaPath + pointer.separator + String(index) + pointer.separator)), root),
      })),
    };
  }
  const accepts = (member === undefined ? undefined : memberSchema(error.parentSchema, member)) ?? schemaAt(root, path);
  const members = accepts === undefined && member !== undefined && isObject(error.parentSchema?.properties) ? Object.keys(error.parentSchema.properties) : undefined;
  return {
    ...base,
    constraint: error.schema as JsonValue,
    ...(accepts === undefined || accepts === root ? {} : { accepts }),
    ...(members === undefined ? {} : { members }),
  };
}

function violations(errors: readonly ErrorObject[], root: JsonObject): JsonObject {
  const top = errors.filter((error) => !errors.some((owner) => within(error, owner)));
  const shown = top.slice(0, maxViolations).map((error) => violation(error, errors, root));
  return { violations: shown, ...(top.length > shown.length ? { violations_omitted: top.length - shown.length } : {}) };
}

export function argumentDiagnostics(tool: string, root: JsonObject, errors: readonly ErrorObject[]): JsonObject {
  return { tool, ...violations(errors, root) };
}
