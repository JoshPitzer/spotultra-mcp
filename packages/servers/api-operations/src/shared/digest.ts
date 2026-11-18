import { createHash, randomBytes, type BinaryToTextEncoding } from "node:crypto";
import { shared } from "./config.js";

const hex = shared.text.hex as BinaryToTextEncoding;

export function digestHex(value: string | Uint8Array, prefixBytes?: number): string {
  const hash = createHash(shared.text.digest_algorithm).update(value);
  return prefixBytes === undefined ? hash.digest(hex) : hash.digest().subarray(0, prefixBytes).toString(hex);
}

export function runningDigest(): { update(value: Uint8Array): void; hex(): string } {
  const hash = createHash(shared.text.digest_algorithm);
  return { update: (value) => { hash.update(value); }, hex: () => hash.digest(hex) };
}

export function randomHex(bytes: number): string {
  return randomBytes(bytes).toString(hex);
}
