import type { InputEncoding } from "../ports/index.js";
import { BODY_PREFIX } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { digestHex } from "../shared/digest.js";
import { isObject } from "../shared/json.js";
import { executionConfig } from "./config.js";

const files = executionConfig.files;
const textEncoding = shared.text.encoding as BufferEncoding;
export type ShownFiles = Map<string, Readonly<Record<string, unknown>>>;

export function matchingEncoding(encodings: readonly InputEncoding[], address: string, siblings: Readonly<Record<string, unknown>>, top: boolean): InputEncoding | undefined {
  const encoding = encodings.find((entry) => entry.member === address);
  if (encoding === undefined) return undefined;
  const member = encoding.when.member;
  const key = top ? member : member.slice(member.lastIndexOf(files.address.member) + files.address.member.length);
  return encoding.when.values.includes(String(siblings[key])) ? encoding : undefined;
}

export function encodedTexts(encodings: readonly InputEncoding[] | undefined, values: unknown): ShownFiles {
  const shown: ShownFiles = new Map();
  if (encodings === undefined || encodings.length === 0 || !isObject(values)) return shown;
  const walk = (value: unknown, address: string, siblings: Readonly<Record<string, unknown>>, top: boolean): void => {
    if (typeof value === "string") {
      if (matchingEncoding(encodings, address, siblings, top) !== undefined) shown.set(value, { bytes: Buffer.byteLength(value, textEncoding), sha256: digestHex(value) });
      return;
    }
    if (Array.isArray(value)) { for (const entry of value) walk(entry, address + files.address.element, {}, false); return; }
    if (isObject(value)) for (const [name, entry] of Object.entries(value)) walk(entry, address + files.address.member + name, value, false);
  };
  for (const [slot, value] of Object.entries(values)) if (slot.startsWith(BODY_PREFIX)) walk(value, slot, values, true);
  return shown;
}
