import { isObject } from "../shared/json.js";
import { requestMember } from "./addresses.js";
import { sourcesConfig } from "./config.js";

const { addresses } = sourcesConfig;

export type GivenValues = ReadonlyMap<string, readonly unknown[]>;

export function givenValues(values: unknown): GivenValues {
  const found = new Map<string, unknown[]>();
  const add = (address: string, ...given: unknown[]): void => { found.set(address, [...found.get(address) ?? [], ...given]); };
  const walk = (value: unknown, address: string): void => {
    if (Array.isArray(value)) { if (!value.length) add(address); for (const entry of value) walk(entry, address + addresses.array_marker); return; }
    if (isObject(value)) { for (const [name, entry] of Object.entries(value)) walk(entry, address + addresses.member_separator + name); return; }
    add(address, value);
  };
  if (isObject(values)) for (const [slot, value] of Object.entries(values)) walk(value, requestMember(slot));
  return found;
}
