import type { OperationExecutorInput, OperationFileReader } from "../ports/index.js";
import type { BodyFile, StreamedBody } from "../requests/index.js";
import { shared } from "../shared/config.js";
import { digestHex, runningDigest } from "../shared/digest.js";
import { executionConfig } from "./config.js";
import { contentWriter, fillingWriter } from "./content.js";
import { OperationExecutorError } from "./errors.js";

export interface Sending {
  changed: boolean;
  bytes: number;
}

function changed(sending: Sending): never {
  sending.changed = true;
  throw new OperationExecutorError(shared.codes.file_changed, { message: executionConfig.files.messages.changed });
}

async function* verifiedBlocks(chunks: AsyncIterable<Uint8Array>, size: number, hashes: readonly string[], sending: Sending): AsyncGenerator<Uint8Array> {
  const blockSize = executionConfig.files.authentication_block_bytes;
  let block = Buffer.alloc(Math.min(blockSize, size));
  let filled = 0;
  let remaining = size;
  let index = 0;
  for await (const chunk of chunks) {
    if (chunk.byteLength > remaining) changed(sending);
    remaining -= chunk.byteLength;
    for (let offset = 0; offset < chunk.byteLength;) {
      const length = Math.min(block.byteLength - filled, chunk.byteLength - offset);
      block.set(chunk.subarray(offset, offset + length), filled);
      offset += length;
      filled += length;
      if (filled !== block.byteLength) continue;
      if (digestHex(block) !== hashes[index]) changed(sending);
      index += 1;
      const unread = size - index * blockSize;
      if (unread <= 0) continue;
      yield block;
      block = Buffer.alloc(Math.min(blockSize, unread));
      filled = 0;
    }
  }
  if (remaining !== 0 || index !== hashes.length) changed(sending);
  if (block.byteLength) yield block;
}

export function readerOf(input: OperationExecutorInput, part: BodyFile): OperationFileReader {
  if (part.spooled !== true) return input.files;
  if (input.spool === undefined) throw new OperationExecutorError(shared.codes.file_changed, { message: executionConfig.files.messages.changed });
  return input.spool.files;
}

export async function* fileBody(input: OperationExecutorInput, body: StreamedBody, sending: Sending, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  for (const part of body.parts) {
    if (part instanceof Uint8Array) { sending.bytes += part.byteLength; yield part; continue; }
    const digest = runningDigest();
    const writing = part.fill === undefined ? contentWriter(part.written) : fillingWriter(part.written, part.fill);
    let read = 0;
    let last: Uint8Array | undefined;
    try {
      const chunks = readerOf(input, part).chunks(part.location, signal);
      const source = part.block_sha256 === undefined ? chunks : verifiedBlocks(chunks, part.bytes, part.block_sha256, sending);
      for await (const chunk of source) {
        read += chunk.byteLength;
        if (read > part.bytes) changed(sending);
        digest.update(chunk);
        if (last?.byteLength) { sending.bytes += last.byteLength; yield last; }
        last = writing.push(chunk).wire;
      }
      last = Buffer.concat([last ?? new Uint8Array(), writing.end().wire]);
    } catch (error) { if (signal.aborted) throw error; changed(sending); }
    if (read !== part.bytes || digest.hex() !== part.sha256) changed(sending);
    if (last.byteLength) { sending.bytes += last.byteLength; yield last; }
  }
}
