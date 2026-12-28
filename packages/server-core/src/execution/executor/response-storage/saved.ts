import type { DownloadedFile, OperationExecutorLimits } from "../../../ports/index.js";
import { shared } from "../../../shared/config.js";
import { itemsOf, type ResponseCollection } from "../../collection.js";
import { executionConfig } from "../../config.js";
import { active, OperationExecutorError } from "../../errors.js";
import { isXmlMediaType } from "../../media-type.js";
import { savedJson, scanSavedJson, type CollectionVisitor, type SavedDownloadReader } from "../../saved-json.js";
import { executorConfig } from "../config.js";

export interface SavedBodyDependencies {
  readonly input: {
    readonly downloads: SavedDownloadReader;
    readonly limits: Pick<OperationExecutorLimits, "response_max_bytes">;
  };
}

const parsedFiles = executorConfig.downloads.parsed_files;

export function isParsed(file: DownloadedFile): boolean {
  return parsedFiles.some((rule) => file.media_type.includes(rule.marker));
}

function streamingJson(file: DownloadedFile): boolean {
  return file.bytes > executionConfig.downloads.stream_json_after_bytes && isParsed(file);
}

function checkExplicitLimit(parts: SavedBodyDependencies, file: DownloadedFile): void {
  const limit = parts.input.limits.response_max_bytes;
  if (limit !== undefined && file.bytes > limit) throw new OperationExecutorError(executionConfig.codes.api_response_too_large, { download: file });
}

export async function inline(parts: SavedBodyDependencies, file: DownloadedFile, signal?: AbortSignal): Promise<unknown> {
  const xml = isXmlMediaType(file.media_type);
  if (!xml && !isParsed(file)) return undefined;
  active(signal);
  checkExplicitLimit(parts, file);
  try {
    if (streamingJson(file)) return await savedJson(parts.input.downloads, file, signal);
    const data = await parts.input.downloads.read(file);
    active(signal);
    const text = new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(data);
    return xml ? text : JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError && "code" in error && error.code === executionConfig.downloads.invalid_encoding_code) return undefined;
    throw error;
  }
}

export async function scanCollection(parts: SavedBodyDependencies, file: DownloadedFile, collection: ResponseCollection, visit: CollectionVisitor, signal?: AbortSignal): Promise<unknown> {
  checkExplicitLimit(parts, file);
  if (streamingJson(file)) {
    try { return await scanSavedJson(parts.input.downloads, file, collection, visit, signal); }
    catch (error) { if (error instanceof SyntaxError) return undefined; throw error; }
  }
  const body = await inline(parts, file, signal);
  const records = itemsOf(body, collection);
  if (records) visit(body, records);
  return body;
}
