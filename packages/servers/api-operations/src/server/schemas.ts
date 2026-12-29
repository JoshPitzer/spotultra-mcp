import { ApiOperationsError, catalogConfig, executionConfig, interleave, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "../planning/config.js";
import { serverConfig } from "./config.js";

const { dimensions, errors, schema, shapes } = serverConfig;

type Owners = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

interface Reference {
  readonly owners: Owners;
  readonly measured: (held: unknown) => JsonValue | undefined;
  readonly unknown: { readonly code: string; readonly message: string };
}

interface Definition {
  readonly question: string;
  readonly definition: string;
  readonly required?: boolean;
  readonly default?: string | null;
}

const definitions: Readonly<Record<string, Definition>> = dimensions.definitions;

function fallbackOf(entry: Definition): string | undefined {
  if (entry.required === true) return dimensions.no_default;
  if (entry.default === undefined) return undefined;
  return interleave(dimensions.default_parts, [entry.default === null ? dimensions.null_default : entry.default]);
}

function position(name: unknown, index: number): JsonObject | undefined {
  if (typeof name !== "string" || !Object.hasOwn(definitions, name)) return undefined;
  const entry = definitions[name]!;
  const fallback = fallbackOf(entry);
  if (fallback === undefined) return undefined;
  return { ...dimensions.item, description: interleave(dimensions.description_parts, [String(index + 1), name, entry.question, entry.definition, fallback]) };
}

function positions(names: readonly unknown[]): JsonValue | undefined {
  const items = names.map(position);
  return items.every((item) => item !== undefined) ? items as JsonObject[] : undefined;
}

const references: ReadonlyMap<string, Reference> = new Map([
  [schema.limit_reference, {
    owners: { projection: executionConfig.settings.limits.projection, planning: planningConfig.limits },
    measured: (held: unknown) => typeof held === "number" ? held : undefined,
    unknown: errors.schema_limit_unknown,
  }],
  [schema.count_reference, {
    owners: { dimensions: catalogConfig.search.dimensions },
    measured: (held: unknown) => Array.isArray(held) ? held.length : undefined,
    unknown: errors.schema_count_unknown,
  }],
  [schema.positions_reference, {
    owners: { dimensions: catalogConfig.search.dimensions },
    measured: (held: unknown) => Array.isArray(held) ? positions(held) : undefined,
    unknown: errors.schema_positions_unknown,
  }],
  [schema.shape_reference, {
    owners: { shapes },
    measured: (held: unknown) => held as JsonValue | undefined,
    unknown: errors.schema_shape_unknown,
  }],
]);

function resolved(reference: Reference, address: JsonValue): JsonValue {
  const [owner, name, ...rest] = typeof address === "string" ? address.split(schema.owner_separator) : [];
  const value = owner === undefined || name === undefined || rest.length > 0 ? undefined : reference.measured(reference.owners[owner]?.[name]);
  if (value === undefined) throw new ApiOperationsError(reference.unknown.code, reference.unknown.message);
  return value;
}

function referenced(value: JsonObject): JsonValue | undefined {
  const [entry, ...others] = Object.entries(value);
  if (entry === undefined || others.length > 0) return undefined;
  const reference = references.get(entry[0]);
  return reference === undefined ? undefined : resolved(reference, entry[1]);
}

function stated(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(stated);
  if (!isObject(value)) return value;
  return referenced(value) ?? Object.fromEntries(Object.entries(value).map(([key, member]) => [key, stated(member)]));
}

export function advertisedSchema(inputSchema: JsonObject): JsonObject {
  return stated(inputSchema) as JsonObject;
}
