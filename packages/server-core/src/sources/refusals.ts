import { isObject, type JsonObject, type JsonValue } from "../shared/json.js";
import { requestAddress } from "./addresses.js";
import { sourcesConfig } from "./config.js";
import { KEYS } from "./shape.js";
import { isLoaded, type ValueSourceDocument, type ValueSourceLayer } from "./types.js";

const { addresses } = sourcesConfig;
const text = sourcesConfig.errors.service_refusal;

function slotAddress(member: string): string | undefined {
  const address = requestAddress(member);
  return address === undefined ? undefined : address.location + addresses.separator + address.path;
}

function supplied(values: unknown): ReadonlyMap<string, readonly unknown[]> {
  const found = new Map<string, unknown[]>();
  const walk = (value: unknown, address: string): void => {
    if (Array.isArray(value)) { for (const entry of value) walk(entry, address + addresses.array_marker); return; }
    if (isObject(value)) { for (const [name, entry] of Object.entries(value)) walk(entry, address + addresses.member_separator + name); return; }
    found.set(address, [...found.get(address) ?? [], value]);
  };
  if (isObject(values)) for (const [slot, value] of Object.entries(values)) walk(value, slot);
  return found;
}

export function serviceRefusalValues(layer: ValueSourceLayer, id: string): readonly unknown[] {
  const loaded = layer.operation(id);
  return isLoaded(loaded) ? (loaded.document[KEYS.service_refusals] ?? []).flatMap((rule) => rule[KEYS.values]) : [];
}

export function memberRefusals(document: ValueSourceDocument, member: string): readonly JsonValue[] {
  return (document[KEYS.service_refusals] ?? []).filter((rule) => rule[KEYS.member] === member).flatMap((rule) => rule[KEYS.values]);
}

export function refusedValues(document: ValueSourceDocument, values: unknown): JsonObject | undefined {
  const refusals = document[KEYS.service_refusals] ?? [];
  if (!refusals.length) return undefined;
  const given = supplied(values);
  const matched = refusals.flatMap((refusal) => {
    const address = slotAddress(refusal[KEYS.member]);
    const at = address === undefined ? [] : given.get(address) ?? [];
    return refusal[KEYS.values].filter((value) => at.includes(value)).map((value): JsonObject => ({
      member: refusal[KEYS.member],
      value,
      basis: text.basis,
      http_status: refusal[KEYS.http_status],
      error_code: refusal[KEYS.error_code],
      correction: refusal[KEYS.correction],
      ...(refusal[KEYS.evidence] === undefined ? {} : { evidence: refusal[KEYS.evidence] }),
    }));
  });
  return matched.length ? { message: text.message, refusals: matched } : undefined;
}
