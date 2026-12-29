import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

function isShown(value) {
  return value !== null && typeof value === "object" && typeof value.sha256 === "string" && typeof value.bytes === "number";
}

export function expectedSegments(body, payloads) {
  const marks = [];
  const text = JSON.stringify(body, (key, value) => {
    if (!isShown(value)) return value;
    marks.push(value.sha256);
    return `\u0000${marks.length - 1}\u0000`;
  });
  const segments = [];
  const pattern = /"\\u0000(\d+)\\u0000"/gu;
  let from = 0;
  for (const match of text.matchAll(pattern)) {
    segments.push(text.slice(from, match.index));
    const payload = payloads.get(marks[Number(match[1])]);
    assert.notEqual(payload, undefined, "the review names a payload that was not given");
    segments.push(payload);
    from = match.index + match[0].length;
  }
  segments.push(text.slice(from));
  return segments;
}

async function* bigPayload(blocks, seed) {
  const block = Buffer.alloc(3 * 21845);
  for (let index = 0; index < blocks; index += 1) {
    const line = `{"block":${index},"seed":${seed},"text":"${"Lorem ipsum dolor sit amet ".repeat(4)}"}\n`;
    for (let at = 0; at < block.length; at += 1) block[at] = line.charCodeAt(at % line.length);
    yield Buffer.from(block);
  }
}

export async function big(blocks, seed) {
  const raw = createHash("sha256");
  const text = createHash("sha256");
  let bytes = 0;
  for await (const block of bigPayload(blocks, seed)) {
    raw.update(block);
    const encoded = block.toString("base64");
    text.update(encoded);
    bytes += encoded.length;
  }
  return { blocks, seed, bytes, sha256: text.digest("hex"), raw_sha256: raw.digest("hex"), async *stream() { for await (const block of bigPayload(blocks, seed)) yield Buffer.from(block.toString("base64")); } };
}

export const largePartAt = 3;
const bigMarker = "\u0000big\u0000";
export const quotedBigMarker = JSON.stringify(bigMarker).slice(1, -1);

export function withLargePart(parts, payload) {
  return [...parts.slice(0, largePartAt), { path: "StaticResources/RegisteredResources/large.json", payloadType: "InlineBase64", payload }, ...parts.slice(largePartAt)];
}

export function withBig(payload, fixture) {
  return {
    parts: withLargePart(fixture.parts, bigMarker),
    pieces: (text) => {
      const at = text.indexOf(quotedBigMarker);
      return (async function* () {
        yield text.slice(0, at);
        yield* payload.stream();
        yield `${text.slice(at + quotedBigMarker.length)}\n`;
      })();
    },
  };
}

export async function writeFixtureFiles(h, folder, fixture) {
  const parts = [];
  for (const part of fixture.parts) {
    const path = join(h.files, folder, part.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(part.payload, "base64"));
    parts.push({ path: part.path, payloadType: part.payloadType, payload: { file: `${folder}/${part.path}` } });
  }
  return parts;
}

export async function writeBigFile(h, name, payload) {
  const path = join(h.files, name);
  const stream = createWriteStream(path);
  for await (const block of bigPayload(payload.blocks, payload.seed)) if (!stream.write(block)) await once(stream, "drain");
  stream.end();
  await once(stream, "finish");
}

export async function digestOf(segments) {
  const hash = createHash("sha256");
  let bytes = 0;
  for (const segment of segments) {
    if (typeof segment === "string") { hash.update(segment); bytes += Buffer.byteLength(segment); continue; }
    hash.update("\"");
    for await (const piece of segment.stream()) { hash.update(piece); bytes += piece.length; }
    hash.update("\"");
    bytes += 2;
  }
  return { sha256: hash.digest("hex"), bytes };
}

export const escapedAll = (value) => Array.from({ length: value.length }, (_, at) => `\\u${value.charCodeAt(at).toString(16).padStart(4, "0")}`).join("");

export function spelled(value, spelling, pieceBytes) {
  return (text) => {
    const literal = JSON.stringify(value);
    assert.ok(text.includes(literal));
    const wire = spelling === "escaped" ? `"${escapedAll(value)}"` : literal;
    const line = Buffer.from(`${text.replace(literal, () => wire)}\n`);
    if (pieceBytes === undefined) return [line];
    const pieces = [];
    for (let at = 0; at < line.length; at += pieceBytes) pieces.push(line.subarray(at, at + pieceBytes));
    return pieces;
  };
}

export function streamedPeriod(zeros, threshold) {
  const marker = "\u0000period\u0000";
  return {
    marker,
    pieces: (text) => {
      const quoted = JSON.stringify(marker).slice(1, -1);
      const at = text.indexOf(quoted);
      return (async function* () {
        yield text.slice(0, at);
        const block = "0".repeat(threshold);
        for (let left = zeros; left > 0; left -= block.length) yield block.slice(0, Math.min(left, block.length));
        yield `7:01:00:00${text.slice(at + quoted.length)}\n`;
      })();
    },
  };
}

export function manyParts(count, seed) {
  return Array.from({ length: count }, (_, index) => ({ path: `Many/${seed}/${index}.json`, payloadType: "InlineBase64", payload: Buffer.from(`{"part":${index},"seed":${seed},"pad":"${"x".repeat(40)}"}`).toString("base64") }));
}
