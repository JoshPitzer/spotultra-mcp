import { pipeline } from "node:stream/promises";
import { parser, type Token } from "stream-json/parser.js";
import Assembler from "stream-json/assembler.js";
import type { DownloadedFile, OperationDownloadWriter } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { runningDigest } from "../shared/digest.js";
import { itemsOf, type ResponseCollection } from "./collection.js";
import { executionConfig } from "./config.js";
import { active, OperationExecutorError } from "./errors.js";

export type CollectionVisitor = (body: unknown, records: readonly unknown[]) => void;

async function* decoded(downloads: OperationDownloadWriter, file: DownloadedFile, signal?: AbortSignal) {
  const chunks = downloads.chunks ? downloads.chunks(file, signal) : [await downloads.read(file)];
  const decoder = new TextDecoder(shared.text.decoder_label, { fatal: true });
  const digest = runningDigest();
  for await (const chunk of chunks) {
    active(signal);
    digest.update(chunk);
    yield decoder.decode(chunk, { stream: true });
  }
  yield decoder.decode();
  if (digest.hex() !== file.sha256) throw new OperationExecutorError(shared.codes.file_changed);
}

async function parse(downloads: OperationDownloadWriter, file: DownloadedFile, collection?: ResponseCollection, visitor?: (ordinal: number, record: unknown) => void, signal?: AbortSignal) {
  const document = new Assembler();
  const ordinals = new WeakMap<unknown[], number>();
  let ordinal = 0;
  let records: unknown[] | undefined;
  const tokens = parser.asStream({ streamValues: false });
  try {
    await pipeline(decoded(downloads, file, signal), tokens, async (source: AsyncIterable<Token>) => {
      for await (const token of source) {
        document.consume(token);
        if (collection && token.name === executionConfig.downloads.start_array && document.depth === collection.members.length + 1
            && document.path.every((member, index) => member === collection.members[index] || index === 0 && collection.aliases?.includes(String(member)) === true) && Array.isArray(document.current)) {
          records = document.current;
          ordinals.set(records, ++ordinal);
        }
        if (records && document.current === records && records.length > 0) {
          const record = records.pop();
          visitor?.(ordinal, record);
        }
      }
    }, { signal });
  } catch (error) {
    active(signal);
    if (error instanceof OperationExecutorError || (error instanceof Error && "code" in error && error.code !== executionConfig.downloads.invalid_encoding_code)) throw error;
    if (error === tokens.errored || error instanceof TypeError) throw new SyntaxError();
    throw error;
  }
  const body = document.current;
  const array = collection && itemsOf(body, collection);
  return { body, ordinal: Array.isArray(array) ? ordinals.get(array) : undefined };
}

export async function savedJson(downloads: OperationDownloadWriter, file: DownloadedFile, signal?: AbortSignal): Promise<unknown> {
  return (await parse(downloads, file, undefined, undefined, signal)).body;
}

export async function scanSavedJson(downloads: OperationDownloadWriter, file: DownloadedFile, collection: ResponseCollection, visit: CollectionVisitor, signal?: AbortSignal): Promise<unknown> {
  const metadata = await parse(downloads, file, collection, undefined, signal);
  if (metadata.ordinal !== undefined) {
    await parse(downloads, file, collection, (ordinal, record) => {
      if (ordinal === metadata.ordinal) visit(metadata.body, [record]);
    }, signal);
  }
  return metadata.body;
}
