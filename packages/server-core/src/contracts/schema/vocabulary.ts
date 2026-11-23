import { shared } from "../../shared/config.js";
import { pattern } from "../../shared/pattern.js";
import { contractsConfig } from "../config.js";

const { grammar, patterns } = contractsConfig;

function mapEntries<T extends object, R>(source: T, build: (value: T[keyof T]) => R): Record<keyof T, R> {
  return Object.fromEntries(Object.entries(source).map(([name, value]) => [name, build(value as T[keyof T])])) as Record<keyof T, R>;
}

export const KEYS = contractsConfig.keys;

export const TYPES = shared.contract.member_types;

export const CLOSED_KEYS: Readonly<Record<keyof typeof grammar.closed_keys, ReadonlySet<string>>> = mapEntries(
  grammar.closed_keys,
  (keys) => new Set(keys),
);

export const PATTERNS: Readonly<Record<keyof typeof patterns, RegExp>> = mapEntries(patterns, pattern);

export const SCALAR_TYPES: ReadonlySet<string> = new Set(grammar.scalar_types);

export const DESCRIPTOR_TYPES: ReadonlySet<string> = new Set(grammar.descriptor_types);

export const REQUEST_DESCRIPTOR_TYPES: ReadonlySet<string> = new Set(grammar.request_descriptor_types);

export const EXECUTION_IDENTITIES: ReadonlySet<string> = new Set(grammar.execution_identities);

export const NAME_SEMANTICS: ReadonlySet<string> = new Set(grammar.name_semantics);
