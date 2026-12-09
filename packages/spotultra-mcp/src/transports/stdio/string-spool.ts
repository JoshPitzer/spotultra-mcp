import type { SpoolWriter } from "../../data/spool.js";
import { stdioConfig } from "./config.js";

const grammar = stdioConfig.reader;
const encoding = grammar.encoding as BufferEncoding;
const byteOf = (text: string): number => Buffer.from(text, encoding)[0]!;
const LINE = byteOf(grammar.line_end);
const QUOTE = byteOf(grammar.quote);
const ESCAPE = byteOf(grammar.escape);
const UNICODE = byteOf(grammar.unicode);
const ESCAPES: ReadonlyMap<number, string> = new Map(Object.entries(grammar.escapes).map(([letter, text]) => [byteOf(letter), text]));
const HEX = new RegExp(grammar.hex.source, grammar.hex.flags);

function highSurrogate(unit: number): boolean {
  return unit >= grammar.high_surrogates.first && unit <= grammar.high_surrogates.last;
}

function endsInHighSurrogate(text: string): boolean {
  return text.length > 0 && highSurrogate(text.charCodeAt(text.length - 1));
}

function escapedBytes(unit: number, afterHigh: boolean): number {
  for (const step of grammar.decoded_bytes.steps) if (unit < step.below) return step.bytes;
  if (afterHigh && unit >= grammar.low_surrogates.first && unit <= grammar.low_surrogates.last) return grammar.decoded_bytes.low_after_high;
  return grammar.decoded_bytes.other;
}

export class StringSpool {
  private decodedBytes = 0;
  private countUnicode: number[] | undefined;
  private afterHigh = false;
  private countEscaped = false;
  private writer: SpoolWriter | undefined;
  private decoder: TextDecoder | undefined;
  private text = "";
  private escaped = false;
  private unicode: number[] | undefined;
  private invalid = false;

  constructor(private readonly chunkBytes: number) {}

  get bytes(): number { return this.decodedBytes; }
  get countingEscape(): boolean { return this.countEscaped; }
  get pendingEscape(): boolean { return this.escaped || this.unicode !== undefined; }
  get valid(): boolean { return !this.invalid; }
  get path(): string { return this.writer!.path; }

  count(byte: number): void {
    if (this.countUnicode !== undefined) {
      this.countUnicode.push(byte);
      if (this.countUnicode.length < grammar.unicode_digits) return;
      const digits = Buffer.from(this.countUnicode).toString(encoding);
      this.countUnicode = undefined;
      if (!HEX.test(digits)) return;
      const unit = Number.parseInt(digits, grammar.hex_radix);
      this.decodedBytes += escapedBytes(unit, this.afterHigh);
      this.afterHigh = highSurrogate(unit);
    } else if (this.countEscaped) {
      this.countEscaped = false;
      if (byte === UNICODE) this.countUnicode = [];
      else { this.decodedBytes += 1; this.afterHigh = false; }
    } else if (byte === ESCAPE) this.countEscaped = true;
    else { this.decodedBytes += 1; this.afterHigh = false; }
  }

  start(writer: SpoolWriter): void {
    this.writer = writer;
    this.decoder = new TextDecoder(grammar.decoder_label, { ignoreBOM: true });
  }

  append(bytes: Uint8Array, from: number): number {
    const byte = bytes[from]!;
    let index = from;
    if (this.unicode !== undefined) {
      this.unicode.push(byte);
      if (this.unicode.length === grammar.unicode_digits) {
        const digits = Buffer.from(this.unicode).toString(encoding);
        if (HEX.test(digits)) this.text += String.fromCharCode(Number.parseInt(digits, grammar.hex_radix));
        else this.invalid = true;
        this.unicode = undefined;
      }
      index += 1;
    } else if (this.escaped) {
      this.escaped = false;
      if (byte === UNICODE) this.unicode = [];
      else {
        const text = ESCAPES.get(byte);
        if (text === undefined) this.invalid = true;
        else this.text += text;
      }
      index += 1;
    } else if (byte === ESCAPE) {
      this.text += this.decoder!.decode();
      this.escaped = true;
      index += 1;
    } else {
      let end = index;
      const limit = Math.min(bytes.length, index + this.chunkBytes);
      while (end < limit && bytes[end] !== QUOTE && bytes[end] !== ESCAPE && bytes[end] !== LINE && bytes[end]! >= grammar.control_below) end += 1;
      if (end === index) {
        this.invalid = true;
        end += 1;
      } else this.text += this.decoder!.decode(bytes.subarray(index, end), { stream: true });
      index = end;
    }
    return index;
  }

  flushIfNeeded(): Promise<void> | undefined {
    if (this.text.length >= this.chunkBytes) return this.flush(false);
    return undefined;
  }

  private async flush(final: boolean): Promise<void> {
    const keep = !final && endsInHighSurrogate(this.text);
    const part = keep ? this.text.slice(0, this.text.length - 1) : this.text;
    this.text = keep ? this.text.slice(this.text.length - 1) : "";
    const bytes = Buffer.from(part, encoding);
    for (let start = 0; start < bytes.length; start += this.chunkBytes) await this.writer!.write(bytes.subarray(start, start + this.chunkBytes));
  }

  async end(): Promise<void> {
    this.text += this.decoder!.decode();
    await this.flush(true);
    await this.writer!.end();
  }

  async discard(): Promise<void> { await this.writer!.discard(); }
}
