import { shared } from "./config.js";
import { pattern } from "./pattern.js";

const { encoding, byte_order_mark: mark, blank, max_bytes: maxBytes } = shared.text.opening;
const leadingBlank = pattern(blank);

export function openingRead(bytes: Uint8Array): boolean {
  return bytes.byteLength >= maxBytes;
}

export function openingText(bytes: Uint8Array): string {
  const text = Buffer.from(bytes.subarray(0, maxBytes)).toString(encoding as BufferEncoding);
  if (mark.startsWith(text)) return "";
  return (text.startsWith(mark) ? text.slice(mark.length) : text).replace(leadingBlank, "");
}

export function canOpen(opening: string): boolean {
  return openingText(Buffer.from(opening, encoding as BufferEncoding)) === opening;
}
