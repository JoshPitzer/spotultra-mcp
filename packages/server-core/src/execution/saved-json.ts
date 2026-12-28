import { pipeline } from "node:stream/promises";
import { parser, type Token } from "stream-json/parser.js";
import Assembler from "stream-json/assembler.js";
import type { DownloadedFile, OperationDownloadWriter } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { runningDigest } from "../shared/digest.js";
import { collectionHead, collectionKey, itemsOf, withItems, type ResponseCollection } from "./collection.js";
import { executionConfig } from "./config.js";
import { active, OperationExecutorError } from "./errors.js";

export type SavedDownloadReader = Pick<OperationDownloadWriter, "read" | "chunks">;

export type CollectionVisitor = (body: unknown, records: readonly unknown[]) => void;

export async function* savedText(downloads: SavedDownloadReader, file: DownloadedFile, fatal: boolean, signal?: AbortSignal): AsyncGenerator<string> {
  const chunks = downloads.chunks ? downloads.chunks(file, signal) : [await downloads.read(file)];
  const decoder = new TextDecoder(shared.text.decoder_label, { fatal });
  const digest = runningDigest();
  for await (const chunk of chunks) {
    active(signal);
    digest.update(chunk);
    yield decoder.decode(chunk, { stream: true });
  }
  yield decoder.decode();
  if (digest.hex() !== file.sha256) throw new OperationExecutorError(shared.codes.file_changed);
}

async function parse(downloads: SavedDownloadReader, file: DownloadedFile, collection?: ResponseCollection, visitor?: (ordinal: number, record: unknown) => void, signal?: AbortSignal, loosely = false) {
  const document = new Assembler();
  const ordinals = new WeakMap<unknown[], number>();
  const loose = new Set<string>();
  let ordinal = 0;
  let records: unknown[] | undefined;
  const tokens = parser.asStream({ streamValues: false });
  try {
    await pipeline(savedText(downloads, file, true, signal), tokens, async (source: AsyncIterable<Token>) => {
      for await (const token of source) {
        document.consume(token);
        if (collection && token.name === executionConfig.downloads.start_array && document.depth === collection.members.length + 1
            && document.path.every((member, index) => member === collection.members[index] || index === 0 && collectionKey(String(member), collection, loosely)) && Array.isArray(document.current)) {
          records = document.current;
          ordinals.set(records, ++ordinal);
          if (!collectionKey(String(document.path[0]), collection, false)) loose.add(String(document.path[0]));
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
  return { body, ordinal: Array.isArray(array) ? ordinals.get(array) : undefined, loose };
}

export async function savedJson(downloads: SavedDownloadReader, file: DownloadedFile, signal?: AbortSignal): Promise<unknown> {
  return (await parse(downloads, file, undefined, undefined, signal)).body;
}

export async function scanSavedJson(downloads: SavedDownloadReader, file: DownloadedFile, collection: ResponseCollection, visit: CollectionVisitor, signal?: AbortSignal): Promise<unknown> {
  const metadata = await parse(downloads, file, collection, undefined, signal, true);
  if (metadata.loose.size === 0) {
    if (metadata.ordinal !== undefined) {
      await parse(downloads, file, collection, (ordinal, record) => {
        if (ordinal === metadata.ordinal) visit(metadata.body, [record]);
      }, signal);
    }
    return metadata.body;
  }
  const head = collectionHead(metadata.body, collection);
  if (head === undefined) return savedJson(downloads, file, signal);
  const chosen: ResponseCollection = { members: [head], prefix: collection.prefix };
  const kept = await parse(downloads, file, chosen, undefined, signal);
  if (kept.ordinal === undefined) return kept.body;
  const body = withItems(kept.body, collection, []);
  await parse(downloads, file, chosen, (ordinal, record) => {
    if (ordinal === kept.ordinal) visit(body, [record]);
  }, signal);
  return body;
}
