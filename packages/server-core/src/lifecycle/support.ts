import { contractsConfig } from "../contracts/config.js";
import type { LifecycleKind } from "../contracts/index.js";
import { isObject } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import { shared } from "../shared/config.js";
import { lifecycleConfig } from "./config.js";
import { LifecycleError } from "./errors.js";
import { own } from "./paths.js";
import type { LifecycleResult } from "./types.js";

export { failureCode, LifecycleError } from "./errors.js";
export { header, withBody } from "./headers.js";
export { deletePath, own, readPath, setPath } from "./paths.js";
export { active, delay, pause, statedThrottle, statedWait } from "./timing.js";
export { cleanHttps, trackingUrl } from "./urls.js";

const { errors } = lifecycleConfig;
const controlCharacters = pattern(shared.patterns.control_characters);

export const lifecycleKinds = contractsConfig.grammar.lifecycle_kinds as { readonly [K in LifecycleKind]: K };

export const outcomes = lifecycleConfig.outcomes as { readonly [K in LifecycleResult["outcome"]]: K };

export function boundedText(value: unknown, maximum?: number): value is string {
  return typeof value === "string" && !!value && value.trim() === value && !controlCharacters.test(value) && (maximum === undefined || Buffer.byteLength(value) <= maximum);
}

export function bytes(value: unknown): number {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new LifecycleError(errors.invalid_lifecycle_json);
  return Buffer.byteLength(encoded);
}

export function sameJson(left: unknown, right: unknown): boolean {
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return left === right;
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => sameJson(item, right[index]));
  if (!isObject(left) || !isObject(right)) return false;
  const a = Object.keys(left).sort();
  const b = Object.keys(right).sort();
  return a.length === b.length && a.every((key, index) => key === b[index] && sameJson(own(left, key).value, own(right, key).value));
}
