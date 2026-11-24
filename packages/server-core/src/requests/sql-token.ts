import { contractsConfig } from "../contracts/config.js";
import { isPlainJsonObject, readOwnDataValue, type LoadedOperationContract, type SqlTokenField } from "../contracts/index.js";
import { LOCATIONS, MEMBER_SEPARATOR, address, indexPath, memberPath } from "../shared/addresses.js";
import type { SqlTokenFill } from "../shared/wire.js";
import { requestsConfig } from "./config.js";
import { dotted } from "./json.js";
import { RequestCompositionError, type RequestLimits, type RequestSlot, type RequestViolation } from "./types.js";
import { validateValue } from "./validation.js";

const settings = requestsConfig.sql_token;
const errors = requestsConfig.errors;
const codes = requestsConfig.violations.codes;
const { credential_modes: credentialModes, sql_token_encodings: tokenEncodings } = contractsConfig.grammar;

export interface SqlTokenPlan {
  readonly wire: ReadonlyMap<string, unknown>;
  readonly preview: ReadonlyMap<string, unknown>;
  readonly filled: ReadonlySet<string>;
  readonly fills: readonly SqlTokenFill[];
}

function reason(path: string, text: string): string {
  const [before, between, after] = settings.refused_message;
  return [before, path, between, text, after].join("");
}

function refuse(code: string, key: string, path: string, violation: string): never {
  throw new RequestCompositionError(code, [{ key, path, code: violation }], reason(key, settings.refused));
}

function withPlaceholder(value: unknown): unknown {
  if (value === contractsConfig.grammar.sql_token_template_token) return settings.placeholder;
  if (Array.isArray(value)) return value.map(withPlaceholder);
  if (isPlainJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, withPlaceholder(entry)]));
  return value;
}

function encoded(field: SqlTokenField): string {
  return field.declaration.encoding === tokenEncodings.token ? settings.placeholder : JSON.stringify(withPlaceholder(field.declaration.template));
}

function fill(field: SqlTokenField): SqlTokenFill {
  return { overhead: Buffer.byteLength(encoded(field)) - Buffer.byteLength(settings.placeholder), limit: field.maxDecodedBytes };
}

function copy(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

function assign(target: unknown, path: string, value: unknown): void {
  const parts = path.split(MEMBER_SEPARATOR);
  let current = target;
  for (const part of parts.slice(0, -1)) {
    if (!isPlainJsonObject(current)) return;
    const next = readOwnDataValue(current, part);
    if (!next.present) (current as Record<string, unknown>)[part] = Object.create(null) as Record<string, unknown>;
    current = readOwnDataValue(current, part).value;
  }
  if (isPlainJsonObject(current)) (current as Record<string, unknown>)[parts.at(-1)!] = value;
}

function descriptorOf(slots: readonly RequestSlot[], key: string): RequestSlot | undefined {
  return slots.find((slot) => slot.key === key);
}

export function planSqlToken(contract: LoadedOperationContract, values: Record<string, unknown>, slots: readonly RequestSlot[], limits: RequestLimits): SqlTokenPlan {
  const wire = new Map<string, unknown>();
  const preview = new Map<string, unknown>();
  const filled = new Set<string>();
  const fills: SqlTokenFill[] = [];
  for (const field of contract.sqlTokenFields ?? []) {
    const key = address(LOCATIONS.body, field.slot);
    const found = readOwnDataValue(values, key);
    if (!found.present) continue;
    const { sets, absent, present } = field.declaration;
    if (field.within === undefined) {
      if (found.value !== settings.marker) {
        if (field.mode === credentialModes.sql_token) refuse(errors.credential_refused, key, field.slot, codes.credential_refused);
        continue;
      }
      for (const name of absent) if (readOwnDataValue(values, address(LOCATIONS.body, name)).present) refuse(errors.sql_token_refused, address(LOCATIONS.body, name), name, codes.sql_token_condition);
      for (const name of present) if (!readOwnDataValue(values, address(LOCATIONS.body, name)).present) refuse(errors.sql_token_refused, address(LOCATIONS.body, name), name, codes.sql_token_condition);
      for (const set of sets) {
        const setKey = address(LOCATIONS.body, set.member);
        const stated = readOwnDataValue(values, setKey);
        if (stated.present && stated.value !== set.value) refuse(errors.sql_token_refused, setKey, set.member, codes.sql_token_condition);
        const slot = descriptorOf(slots, setKey);
        const violations: RequestViolation[] = [];
        if (slot === undefined) refuse(errors.sql_token_refused, setKey, set.member, codes.sql_token_condition);
        validateValue(set.value, slot.descriptor, setKey, set.member, violations, limits);
        if (violations.length) refuse(errors.sql_token_refused, setKey, set.member, codes.sql_token_condition);
        values[setKey] = set.value;
      }
      wire.set(key, encoded(field));
      preview.set(key, copy(settings.preview));
      filled.add(field.slot);
      fills.push(fill(field));
      continue;
    }
    if (!Array.isArray(found.value)) continue;
    const wired = (wire.get(key) ?? copy(found.value)) as unknown[];
    const shown = (preview.get(key) ?? copy(found.value)) as unknown[];
    found.value.forEach((element, index) => {
      const at = indexPath(field.slot, index);
      const stated = dotted(element, field.within!);
      if (!stated.present) return;
      if (stated.value !== settings.marker) refuse(errors.credential_refused, key, memberPath(at, field.within!), codes.credential_refused);
      for (const name of absent) if (dotted(element, name).present) refuse(errors.sql_token_refused, key, memberPath(at, name), codes.sql_token_condition);
      for (const name of present) if (!dotted(element, name).present) refuse(errors.sql_token_refused, key, memberPath(at, name), codes.sql_token_condition);
      for (const set of sets) {
        const current = dotted(element, set.member);
        if (current.present && current.value !== set.value) refuse(errors.sql_token_refused, key, memberPath(at, set.member), codes.sql_token_condition);
        assign(wired[index], set.member, set.value);
        assign(shown[index], set.member, set.value);
      }
      assign(wired[index], field.within!, encoded(field));
      assign(shown[index], field.within!, copy(settings.preview));
      fills.push(fill(field));
    });
    wire.set(key, wired);
    preview.set(key, shown);
  }
  return { wire, preview, filled, fills };
}

export function placeholderCount(text: string): number {
  return text.split(settings.placeholder).length - 1;
}

export function holdsPlaceholder(value: unknown): boolean {
  return placeholderCount(JSON.stringify(value) ?? "") > 0;
}

export function placeholderRefused(): never {
  throw new RequestCompositionError(errors.sql_token_refused, [], reason(LOCATIONS.body, settings.placeholder_refused));
}

export function withSqlTokenSets(contract: LoadedOperationContract, values: unknown): unknown {
  if (!isPlainJsonObject(values)) return values;
  const given = values as Record<string, unknown>;
  const added = Object.create(null) as Record<string, unknown>;
  for (const field of contract.sqlTokenFields ?? []) {
    if (field.within !== undefined || readOwnDataValue(given, address(LOCATIONS.body, field.slot)).value !== settings.marker) continue;
    for (const set of field.declaration.sets) {
      const key = address(LOCATIONS.body, set.member);
      if (!readOwnDataValue(given, key).present) added[key] = set.value;
    }
  }
  return Object.keys(added).length === 0 ? values : { ...given, ...added };
}
