import { createHash, randomBytes, type BinaryToTextEncoding } from "node:crypto";
import { shared } from "./config.js";

const hex = shared.text.hex as BinaryToTextEncoding;

export function digestHex(value: string | Uint8Array): string {
  return createHash(shared.text.digest_algorithm).update(value).digest(hex);
}

export function randomHex(bytes: number): string {
  return randomBytes(bytes).toString(hex);
}
