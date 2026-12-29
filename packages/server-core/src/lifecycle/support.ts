import { contractsConfig } from "../contracts/config.js";
import type { LifecycleKind } from "../contracts/index.js";
import { pattern } from "../shared/pattern.js";
import { shared } from "../shared/config.js";
import { lifecycleConfig } from "./config.js";
import type { LifecycleResult } from "./types.js";

const controlCharacters = pattern(shared.patterns.control_characters);

export const lifecycleKinds = contractsConfig.grammar.lifecycle_kinds as { readonly [K in LifecycleKind]: K };

export const outcomes = lifecycleConfig.outcomes as { readonly [K in LifecycleResult["outcome"]]: K };

export function boundedText(value: unknown, maximum?: number): value is string {
  return typeof value === "string" && !!value && value.trim() === value && !controlCharacters.test(value) && (maximum === undefined || Buffer.byteLength(value) <= maximum);
}
