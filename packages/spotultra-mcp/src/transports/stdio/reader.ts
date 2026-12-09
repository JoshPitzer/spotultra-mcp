import type { SpoolWriter } from "../../data/spool.js";
import { stdioConfig } from "./config.js";
import { StringSpool } from "./string-spool.js";

const grammar = stdioConfig.reader;
const encoding = grammar.encoding as BufferEncoding;
const byteOf = (text: string): number => Buffer.from(text, encoding)[0]!;
const LINE = byteOf(grammar.line_end);
const QUOTE = byteOf(grammar.quote);
const ESCAPE = byteOf(grammar.escape);
const OBJECT_OPEN = byteOf(grammar.object_open);
const OBJECT_CLOSE = byteOf(grammar.object_close);
const ARRAY_OPEN = byteOf(grammar.array_open);
const ARRAY_CLOSE = byteOf(grammar.array_close);
const MEMBER = byteOf(grammar.member_separator);
const NAME = byteOf(grammar.name_separator);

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

export function createLineReader(settings: LineReaderSettings, open: () => Promise<SpoolWriter | undefined>, remove: (paths: readonly string[]) => Promise<void>): LineReader {
  let pieces: Uint8Array[] = [];
  let small: Uint8Array[] = [];
  let smallString: StringSpool | undefined;
  let inSmall = false;
  let inKey = false;
  let escaped = false;
  let keyNext = false;
  let unspoolable = false;
  let stack: number[] = [];
  let spooling: StringSpool | undefined;
  let spooled: string[] = [];
  let invalid = false;

  async function spoolBytes(bytes: Uint8Array, from: number): Promise<number> {
    const state = spooling!;
    let index = from;
    while (index < bytes.length) {
      const byte = bytes[index]!;
      if (byte === LINE) return index;
      if (byte === QUOTE && !state.pendingEscape) {
        await state.end();
        spooled.push(state.path);
        pieces.push(Buffer.from(JSON.stringify(state.path), encoding));
        spooling = undefined;
        return index + 1;
      }
      index = state.append(bytes, index);
      if (!state.valid) invalid = true;
      const written = state.flushIfNeeded();
      if (written !== undefined) await written;
    }
    return index;
  }

  async function startSpooling(): Promise<boolean> {
    const writer = await open();
    if (writer === undefined) return false;
    spooling = smallString!;
    spooling.start(writer);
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
    smallString = undefined;
    inSmall = false;
    escaped = false;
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
    finally { await open?.discard(); }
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
        if (byte === QUOTE && !smallString!.countingEscape) {
          flush(index);
          start = index;
          pieces.push(Buffer.concat(small));
          small = [];
          endSmall();
          unspoolable = false;
          continue;
        }
        smallString!.count(byte);
        if (smallString!.bytes > settings.threshold_bytes && !unspoolable) {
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
            smallString = new StringSpool(settings.chunk_bytes);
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
