import { escapedXml, RequestCompositionError, type BodyFile, type ComposedOperationRequest } from "../requests/index.js";
import { requestsConfig } from "../requests/config.js";
import type { StreamedBody } from "../shared/wire.js";
import { shared } from "../shared/config.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";

const codes = executionConfig.codes;
const files = executionConfig.files;
const written = files.written;
const textEncoding = shared.text.encoding as BufferEncoding;
const base64 = files.base64.encoding as BufferEncoding;
const empty = new Uint8Array();

export interface WrittenPiece {
  readonly text: Uint8Array;
  readonly wire: Uint8Array;
}

export interface ContentWriter {
  push(chunk: Uint8Array): WrittenPiece;
  end(): WrittenPiece;
}

export interface FillingWriter extends ContentWriter {
  absent(): readonly string[];
}

function same(bytes: Uint8Array): WrittenPiece {
  return { text: bytes, wire: bytes };
}

function base64Writer(): ContentWriter {
  let carry: Buffer = Buffer.alloc(0);
  return {
    push(chunk) {
      const all = Buffer.concat([carry, chunk]);
      const whole = all.length - all.length % files.base64.group_bytes;
      carry = Buffer.from(all.subarray(whole));
      return same(Buffer.from(all.subarray(0, whole).toString(base64)));
    },
    end: () => same(Buffer.from(carry.toString(base64))),
  };
}

function decodedBase64(text: Buffer, final: boolean): Buffer {
  const decoded = Buffer.from(text.toString(textEncoding), base64);
  if (!final && text.includes(files.base64.padding) || decoded.toString(base64) !== text.toString(textEncoding)) throw new RequestCompositionError(requestsConfig.errors.binary_invalid);
  return decoded;
}

function fromBase64Writer(): ContentWriter {
  let carry: Buffer = Buffer.alloc(0);
  return {
    push(chunk) {
      const all = Buffer.concat([carry, chunk]);
      const held = all.length % files.base64.group_chars || files.base64.group_chars;
      const whole = Math.max(all.length - held, 0);
      carry = Buffer.from(all.subarray(whole));
      return same(decodedBase64(all.subarray(0, whole), false));
    },
    end: () => same(decodedBase64(carry, true)),
  };
}

function textWriter(escape: (text: string) => string): ContentWriter {
  const decoder = new TextDecoder(shared.text.decoder_label, { fatal: true, ignoreBOM: true });
  const piece = (text: string): WrittenPiece => ({ text: Buffer.from(text, textEncoding), wire: Buffer.from(escape(text), textEncoding) });
  return { push: (chunk) => piece(decoder.decode(chunk, { stream: true })), end: () => piece(decoder.decode()) };
}

function jsonText(text: string): string {
  const quoted = JSON.stringify(text);
  return quoted.slice(files.json_quote.length, quoted.length - files.json_quote.length);
}

export function contentWriter(as: string): ContentWriter {
  if (as === written.bytes) return { push: same, end: () => same(empty) };
  if (as === written.base64) return base64Writer();
  if (as === written.from_base64) return fromBase64Writer();
  if (as === written.xml_text) return textWriter(escapedXml);
  if (as === written.plain_text) return textWriter((text) => text);
  return textWriter(jsonText);
}

interface FillMark {
  readonly text: string;
  readonly mark: Buffer;
  readonly value: Buffer;
}

function earliest(bytes: Buffer, from: number, marks: readonly FillMark[]): { readonly at: number; readonly found: FillMark } | undefined {
  let first: { readonly at: number; readonly found: FillMark } | undefined;
  for (const found of marks) {
    const at = bytes.indexOf(found.mark, from);
    if (at >= 0 && (first === undefined || at < first.at)) first = { at, found };
  }
  return first;
}

export function fillingWriter(as: string, fill: Readonly<Record<string, string>>): FillingWriter {
  const inner = contentWriter(as);
  const marks = Object.entries(fill).map(([text, value]) => ({ text, mark: Buffer.from(text, textEncoding), value: Buffer.from(value, textEncoding) })).sort((left, right) => right.mark.byteLength - left.mark.byteLength);
  const longest = marks[0]?.mark.byteLength ?? 0;
  const seen = new Set<string>();
  let carry: Buffer = Buffer.alloc(0);
  const replaced = (chunk: Uint8Array, final: boolean): Buffer => {
    const all = Buffer.concat([carry, chunk]);
    const settled = final ? all.byteLength : Math.max(all.byteLength - longest + 1, 0);
    const pieces: Buffer[] = [];
    let from = 0;
    for (let next = earliest(all, from, marks); next !== undefined && next.at < settled; next = earliest(all, from, marks)) {
      pieces.push(all.subarray(from, next.at), next.found.value);
      seen.add(next.found.text);
      from = next.at + next.found.mark.byteLength;
    }
    const until = Math.max(from, settled);
    pieces.push(all.subarray(from, until));
    carry = Buffer.from(all.subarray(until));
    return Buffer.concat(pieces);
  };
  return {
    push: (chunk) => inner.push(replaced(chunk, false)),
    end() {
      const last = inner.push(replaced(empty, true));
      const end = inner.end();
      return { text: Buffer.concat([last.text, end.text]), wire: Buffer.concat([last.wire, end.wire]) };
    },
    absent: () => marks.filter((entry) => !seen.has(entry.text)).map((entry) => entry.text),
  };
}

export function chosenWriter(as: string, fill: Readonly<Record<string, string>> | undefined): { readonly writing: ContentWriter; readonly filling?: FillingWriter } {
  if (fill === undefined) return { writing: contentWriter(as) };
  const filling = fillingWriter(as, fill);
  return { writing: filling, filling };
}

export function isStreamed(body: ComposedOperationRequest["body"]): body is Exclude<ComposedOperationRequest["body"], string | Uint8Array | undefined> {
  return typeof body === "object" && !(body instanceof Uint8Array);
}

export function markCount(body: ComposedOperationRequest["body"], mark: string): number {
  if (typeof body === "string") return body.split(mark).length - 1;
  if (!isStreamed(body)) return -1;
  return body.parts.reduce((total, part) => part instanceof Uint8Array ? total + Buffer.from(part).toString(textEncoding).split(mark).length - 1 : total, 0);
}

export function withMarksFilled(body: string | StreamedBody, mark: string, filled: string): string | StreamedBody {
  if (typeof body === "string") return body.split(mark).join(filled);
  const parts = body.parts.map((part) => part instanceof Uint8Array ? Buffer.from(Buffer.from(part).toString(textEncoding).split(mark).join(filled), textEncoding) : part);
  return { parts, bytes: parts.reduce((total, part) => total + (part instanceof Uint8Array ? part.byteLength : part.wire_bytes), 0) };
}

export function withFiles(request: ComposedOperationRequest, held: ReadonlyMap<string, BodyFile> | undefined): ComposedOperationRequest {
  if (held === undefined || held.size === 0) return request;
  const body = request.body;
  if (body === undefined || isStreamed(body)) throw new OperationExecutorError(codes.file_reference_invalid, { message: files.messages.not_sent });
  const whole = typeof body === "string" ? Buffer.from(body, textEncoding) : Buffer.from(body);
  const places = [...held].map(([token, file]) => {
    const mark = typeof body === "string" ? Buffer.from(token, textEncoding) : Buffer.from(token, base64);
    const at = whole.indexOf(mark);
    if (at < 0 || whole.indexOf(mark, at + mark.length) >= 0) throw new OperationExecutorError(codes.file_reference_invalid, { message: files.messages.not_sent });
    return { at, end: at + mark.length, file };
  }).sort((left, right) => left.at - right.at);
  const parts: (Uint8Array | BodyFile)[] = [];
  let from = 0;
  for (const place of places) {
    if (place.at > from) parts.push(whole.subarray(from, place.at));
    parts.push(place.file);
    from = place.end;
  }
  if (from < whole.length) parts.push(whole.subarray(from));
  const bytes = parts.reduce((total, part) => total + (part instanceof Uint8Array ? part.byteLength : part.wire_bytes), 0);
  const length = { [shared.http.outgoing_headers.content_length]: String(bytes) };
  return {
    ...request, headers: Object.freeze({ ...request.headers, ...length }), body: { parts, bytes },
    display: { ...request.display, headers: Object.freeze({ ...request.display.headers, ...length }) },
  };
}
