import type { SpoolWriter } from "../../data/spool.js";
import { stdioConfig } from "./config.js";

const grammar = stdioConfig.reader;
const encoding = grammar.encoding as BufferEncoding;
const byteOf = (text: string): number => Buffer.from(text, encoding)[0]!;
const LINE = byteOf(grammar.line_end);
const QUOTE = byteOf(grammar.quote);
const ESCAPE = byteOf(grammar.escape);
const UNICODE = byteOf(grammar.unicode);
const OBJECT_OPEN = byteOf(grammar.object_open);
const OBJECT_CLOSE = byteOf(grammar.object_close);
const ARRAY_OPEN = byteOf(grammar.array_open);
const ARRAY_CLOSE = byteOf(grammar.array_close);
const MEMBER = byteOf(grammar.member_separator);
const NAME = byteOf(grammar.name_separator);
const ESCAPES: ReadonlyMap<number, string> = new Map(Object.entries(grammar.escapes).map(([letter, text]) => [byteOf(letter), text]));
const HEX = new RegExp(grammar.hex.source, grammar.hex.flags);

export interface ReadLine {
  readonly text: string;
  readonly spooled: readonly string[];
  readonly valid: boolean;
}

export interface LineReader {
  push(chunk: Uint8Array): Promise<ReadLine[]>;
  clear(): Promise<void>;
}

export interface LineReaderSettings {
  readonly threshold_bytes: number;
  readonly chunk_bytes: number;
}

interface Spooling {
  readonly writer: SpoolWriter;
  readonly decoder: TextDecoder;
  text: string;
  escaped: boolean;
  unicode?: number[];
}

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

export function createLineReader(settings: LineReaderSettings, open: () => Promise<SpoolWriter | undefined>, remove: (paths: readonly string[]) => Promise<void>): LineReader {
  let pieces: Uint8Array[] = [];
  let small: Uint8Array[] = [];
  let decodedBytes = 0;
  let smallUnicode: number[] | undefined;
  let afterHigh = false;
  let inSmall = false;
  let inKey = false;
  let escaped = false;
  let keyNext = false;
  let unspoolable = false;
  let stack: number[] = [];
  let spooling: Spooling | undefined;
  let spooled: string[] = [];
  let invalid = false;

  async function written(final: boolean): Promise<void> {
    const state = spooling!;
    const keep = !final && endsInHighSurrogate(state.text);
    const part = keep ? state.text.slice(0, state.text.length - 1) : state.text;
    state.text = keep ? state.text.slice(state.text.length - 1) : "";
    const bytes = Buffer.from(part, encoding);
    for (let start = 0; start < bytes.length; start += settings.chunk_bytes) await state.writer.write(bytes.subarray(start, start + settings.chunk_bytes));
  }

  async function spoolBytes(bytes: Uint8Array, from: number): Promise<number> {
    const state = spooling!;
    let index = from;
    while (index < bytes.length) {
      const byte = bytes[index]!;
      if (byte === LINE) return index;
      if (state.unicode !== undefined) {
        state.unicode.push(byte);
        if (state.unicode.length === grammar.unicode_digits) {
          const digits = Buffer.from(state.unicode).toString(encoding);
          if (HEX.test(digits)) state.text += String.fromCharCode(Number.parseInt(digits, grammar.hex_radix));
          else invalid = true;
          delete state.unicode;
        }
        index += 1;
      } else if (state.escaped) {
        state.escaped = false;
        if (byte === UNICODE) state.unicode = [];
        else {
          const text = ESCAPES.get(byte);
          if (text === undefined) invalid = true;
          else state.text += text;
        }
        index += 1;
      } else if (byte === ESCAPE) {
        state.text += state.decoder.decode();
        state.escaped = true;
        index += 1;
      } else if (byte === QUOTE) {
        state.text += state.decoder.decode();
        await written(true);
        await state.writer.end();
        spooled.push(state.writer.path);
        pieces.push(Buffer.from(JSON.stringify(state.writer.path), encoding));
        spooling = undefined;
        return index + 1;
      } else {
        let end = index;
        const limit = Math.min(bytes.length, index + settings.chunk_bytes);
        while (end < limit && bytes[end] !== QUOTE && bytes[end] !== ESCAPE && bytes[end] !== LINE && bytes[end]! >= grammar.control_below) end += 1;
        if (end === index) {
          invalid = true;
          end += 1;
        } else state.text += state.decoder.decode(bytes.subarray(index, end), { stream: true });
        index = end;
      }
      if (state.text.length >= settings.chunk_bytes) await written(false);
    }
    return index;
  }

  async function startSpooling(): Promise<boolean> {
    const writer = await open();
    if (writer === undefined) return false;
    spooling = { writer, decoder: new TextDecoder(grammar.decoder_label, { ignoreBOM: true }), text: "", escaped: false };
    const held = Buffer.concat(small).subarray(1);
    small = [];
    endSmall();
    await spoolBytes(held, 0);
    return true;
  }

  function structure(byte: number): void {
    if (byte === OBJECT_OPEN) { stack.push(byte); keyNext = true; }
    else if (byte === ARRAY_OPEN) { stack.push(byte); keyNext = false; }
    else if (byte === OBJECT_CLOSE || byte === ARRAY_CLOSE) { stack.pop(); keyNext = false; }
    else if (byte === MEMBER) keyNext = stack[stack.length - 1] === OBJECT_OPEN;
    else if (byte === NAME) keyNext = false;
  }

  function endSmall(): void {
    decodedBytes = 0;
    smallUnicode = undefined;
    afterHigh = false;
    inSmall = false;
    escaped = false;
  }

  function counted(byte: number): void {
    if (smallUnicode !== undefined) {
      smallUnicode.push(byte);
      if (smallUnicode.length < grammar.unicode_digits) return;
      const digits = Buffer.from(smallUnicode).toString(encoding);
      smallUnicode = undefined;
      if (!HEX.test(digits)) return;
      const unit = Number.parseInt(digits, grammar.hex_radix);
      decodedBytes += escapedBytes(unit, afterHigh);
      afterHigh = highSurrogate(unit);
    } else if (escaped) {
      escaped = false;
      if (byte === UNICODE) smallUnicode = [];
      else { decodedBytes += 1; afterHigh = false; }
    } else if (byte === ESCAPE) escaped = true;
    else { decodedBytes += 1; afterHigh = false; }
  }

  async function clear(): Promise<void> {
    const open = spooling;
    pieces = [];
    small = [];
    endSmall();
    inKey = false;
    keyNext = false;
    unspoolable = false;
    stack = [];
    spooling = undefined;
    const completed = spooled;
    spooled = [];
    invalid = false;
    try { await remove(completed); }
    finally { await open?.writer.discard(); }
  }

  async function endLine(): Promise<ReadLine> {
    const whole = Buffer.concat([...pieces, ...small]).toString(encoding);
    const text = whole.endsWith(grammar.carriage_return) ? whole.slice(0, whole.length - grammar.carriage_return.length) : whole;
    const line = { text, spooled, valid: !invalid && spooling === undefined };
    spooled = [];
    try { await clear(); } catch (error) { await remove(line.spooled); throw error; }
    return line;
  }

  async function scan(chunk: Uint8Array, lines: ReadLine[]): Promise<void> {
    let start = 0;
    let index = 0;
    const flush = (end: number): void => {
      if (end <= start || spooling !== undefined) return;
      (inSmall ? small : pieces).push(chunk.subarray(start, end));
    };
    while (index < chunk.length) {
      const byte = chunk[index]!;
      if (byte === LINE) {
        flush(index);
        lines.push(await endLine());
        index += 1;
        start = index;
      } else if (spooling !== undefined) {
        index = await spoolBytes(chunk, index);
        start = index;
      } else if (inSmall) {
        index += 1;
        if (byte === QUOTE && !escaped) {
          flush(index);
          start = index;
          pieces.push(Buffer.concat(small));
          small = [];
          endSmall();
          unspoolable = false;
          continue;
        }
        counted(byte);
        if (decodedBytes > settings.threshold_bytes && !unspoolable) {
          flush(index);
          start = index;
          if (!await startSpooling()) unspoolable = true;
        }
      } else {
        if (inKey) {
          if (escaped) escaped = false;
          else if (byte === ESCAPE) escaped = true;
          else if (byte === QUOTE) { inKey = false; keyNext = false; }
        } else if (byte === QUOTE) {
          if (keyNext) inKey = true;
          else {
            flush(index);
            start = index;
            endSmall();
            inSmall = true;
          }
        } else structure(byte);
        index += 1;
      }
    }
    flush(chunk.length);
  }

  async function push(chunk: Uint8Array): Promise<ReadLine[]> {
    const lines: ReadLine[] = [];
    try { await scan(chunk, lines); } catch (error) {
      try { await remove(lines.flatMap((line) => line.spooled)); }
      finally { await clear(); }
      throw error;
    }
    return lines;
  }

  return { push, clear };
}
