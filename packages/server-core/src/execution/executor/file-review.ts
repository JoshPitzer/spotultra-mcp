import type { InvocationTarget, LocalFile, OperationFileReader } from "../../ports/index.js";
import { RequestCompositionError, type BodyFile } from "../../requests/index.js";
import { requestsConfig } from "../../requests/config.js";
import { shared } from "../../shared/config.js";
import { runningDigest } from "../../shared/digest.js";
import { ApiOperationsError } from "../../shared/errors.js";
import { contentWriter, fillingWriter, type ContentWriter, type FillingWriter, type WrittenPiece } from "../content.js";
import { OperationExecutorError } from "../errors.js";
import { executorConfig } from "./config.js";

const codes = executorConfig.codes;
const files = executorConfig.files;
const textEncoding = shared.text.encoding as BufferEncoding;
const placeholderMark = Buffer.from(requestsConfig.sql_token.placeholder, textEncoding);

export interface HeldFile {
  readonly file: BodyFile;
  readonly shown: Readonly<Record<string, unknown>>;
}

interface BlockProgress {
  hash: ReturnType<typeof runningDigest>;
  readonly digests: string[];
}

interface FileProgress {
  readonly source: LocalFile;
  readonly whole: ReturnType<typeof runningDigest>;
  readonly content: ReturnType<typeof runningDigest>;
  readonly writing: ContentWriter;
  readonly blocks?: BlockProgress;
  readonly filling?: FillingWriter;
  read: number;
  text: number;
  wire: number;
  units?: number;
  marks?: { carry: Buffer; count: number };
  ready?: HeldFile;
}

export type FilePreparation = Map<string, FileProgress>;

export interface FileReview {
  readonly request: NonNullable<InvocationTarget["review"]>;
  readonly preparation: FilePreparation;
}

function changed(): never {
  throw new OperationExecutorError(shared.codes.file_changed, { message: files.messages.changed });
}

function sameFile(left: LocalFile, right: LocalFile): boolean {
  return left.location === right.location && left.path === right.path && left.bytes === right.bytes && left.revision === right.revision;
}

function checkBudget(review: FileReview | undefined): void {
  if (review === undefined) return;
  review.request.signal.throwIfAborted();
  if (!review.request.withinBudget()) throw new OperationExecutorError(codes.timeout_or_cancelled);
}

function take(progress: FileProgress, piece: WrittenPiece): void {
  progress.content.update(piece.text);
  progress.text += piece.text.byteLength;
  progress.wire += piece.wire.byteLength;
}

function textUnits(bytes: Uint8Array): number {
  let units = 0;
  for (const byte of bytes) {
    if ((byte & files.utf8.continuation_mask) !== files.utf8.continuation) units += 1;
    if (byte >= files.utf8.four_byte_lead) units += 1;
  }
  return units;
}

function countMarks(marks: NonNullable<FileProgress["marks"]>, bytes: Uint8Array): void {
  const all = Buffer.concat([marks.carry, bytes]);
  let end = 0;
  for (let at = all.indexOf(placeholderMark); at >= 0; at = all.indexOf(placeholderMark, end)) {
    marks.count += 1;
    end = at + placeholderMark.byteLength;
  }
  marks.carry = Buffer.from(all.subarray(Math.max(end, all.length - placeholderMark.byteLength + 1)));
}

function addBytes(progress: FileProgress, bytes: Uint8Array): void {
  if (progress.units !== undefined) progress.units += textUnits(bytes);
  if (progress.marks !== undefined) countMarks(progress.marks, bytes);
  take(progress, progress.writing.push(bytes));
  progress.whole.update(bytes);
  progress.read += bytes.byteLength;
  if (progress.blocks === undefined) return;
  progress.blocks.hash.update(bytes);
  if (progress.read % files.authentication_block_bytes === 0) {
    progress.blocks.digests.push(progress.blocks.hash.hex());
    progress.blocks.hash = runningDigest();
  }
}

export async function held(reader: OperationFileReader, slot: string, reference: string, file: LocalFile, written: string, review?: FileReview, counted = false, fill?: Readonly<Record<string, string>>): Promise<HeldFile> {
  const key = JSON.stringify([slot, reference, written, ...(fill === undefined ? [] : [Object.entries(fill)])]);
  let progress = review?.preparation.get(key);
  if (progress === undefined) {
    const filling = fill === undefined ? undefined : fillingWriter(written, fill);
    progress = {
      source: file, whole: runningDigest(), content: runningDigest(), writing: filling ?? contentWriter(written), ...(filling === undefined ? {} : { filling }), read: 0, text: 0, wire: 0,
      ...(counted ? { units: 0, marks: { carry: Buffer.alloc(0), count: 0 } } : {}),
      ...(review?.request.authenticateBlocks === true ? { blocks: { hash: runningDigest(), digests: [] } } : {}),
    };
    review?.preparation.set(key, progress);
  }
  if (!sameFile(progress.source, file)) changed();
  checkBudget(review);
  if (progress.ready !== undefined) return progress.ready;
  const signal = review?.request.signal;
  try {
    for await (const chunk of reader.chunks(file.location, signal, review === undefined ? undefined : progress.read, review === undefined ? undefined : file.revision)) {
      if (review === undefined) { addBytes(progress, chunk); continue; }
      if (progress.read + chunk.byteLength > file.bytes) changed();
      for (let offset = 0; offset < chunk.byteLength;) {
        checkBudget(review);
        const room = files.authentication_block_bytes - progress.read % files.authentication_block_bytes;
        const end = Math.min(offset + room, chunk.byteLength);
        addBytes(progress, chunk.subarray(offset, end));
        offset = end;
      }
      checkBudget(review);
    }
    if (review !== undefined) {
      const found = await reader.find(reference).catch(() => changed());
      if (!sameFile(file, found) || progress.read !== file.bytes) changed();
    }
    take(progress, progress.writing.end());
  } catch (error) {
    if (error instanceof OperationExecutorError || error instanceof RequestCompositionError || signal?.aborted) throw error;
    if (error instanceof ApiOperationsError && error.code === shared.codes.file_changed) changed();
    if (error instanceof ApiOperationsError) throw new OperationExecutorError(codes.file_reference_invalid, { ...error.details, slot, message: error.message });
    throw new OperationExecutorError(codes.file_reference_invalid, { slot, message: error instanceof TypeError ? files.messages.not_text : files.messages.unreadable });
  }
  const absent = progress.filling?.absent() ?? [];
  if (absent.length) throw new OperationExecutorError(codes.file_reference_invalid, { slot, file: file.path, absent, message: files.messages.fill_absent });
  const blocks = progress.blocks;
  if (blocks !== undefined && progress.read % files.authentication_block_bytes !== 0) blocks.digests.push(blocks.hash.hex());
  const sha256 = progress.whole.hex();
  progress.ready = {
    file: { location: file.location, bytes: progress.read, sha256, written, wire_bytes: progress.wire, ...(fill === undefined ? {} : { fill }), ...(blocks === undefined ? {} : { block_sha256: blocks.digests }), ...(progress.units === undefined ? {} : { characters: progress.units }), ...(progress.marks === undefined ? {} : { placeholders: progress.marks.count }) },
    shown: { file: file.path, bytes: progress.text, sha256: progress.content.hex(), file_bytes: progress.read, file_sha256: sha256, ...(fill === undefined ? {} : { fill }) },
  };
  return progress.ready;
}
