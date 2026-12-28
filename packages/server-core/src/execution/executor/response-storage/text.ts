import { UNLIMITED } from "../../../responses/index.js";
import { jsonBytes, type ResponseVariant } from "../../../contracts/index.js";
import type { DownloadedFile } from "../../../ports/index.js";
import { valueMeets } from "../../collection.js";
import type { SelectedContent } from "../../projection.js";
import { savedText, type SavedDownloadReader } from "../../saved-json.js";
import { executorConfig } from "../config.js";

const { text_lines: lines } = executorConfig.downloads;
const offsetName = executorConfig.arguments.offset;

export interface TextRequest {
  readonly search?: string;
  readonly offset: number;
  readonly maxItems: number;
  readonly maxBytes: number;
}

export interface TextPage extends SelectedContent {
  readonly total: number;
  readonly matched: number;
  readonly returned: number;
}

export interface StoredText {
  readonly lines: number;
}

export function declaresText(variant: ResponseVariant | undefined): boolean {
  return variant?.privateArtifactOutput?.text === true;
}

async function* linesOf(downloads: SavedDownloadReader, file: DownloadedFile, signal?: AbortSignal): AsyncGenerator<string> {
  let open = "";
  for await (const text of savedText(downloads, file, false, signal)) {
    const [end = "", ...started] = text.split(lines.separator);
    open += end;
    for (const next of started) {
      yield open;
      open = next;
    }
  }
  if (open !== "") yield open;
}

function fitting(line: string, budget: number): string {
  let bytes = jsonBytes("");
  let end = 0;
  for (const character of line) {
    bytes += jsonBytes(character) - jsonBytes("");
    if (bytes > budget) break;
    end += character.length;
  }
  return line.slice(0, end);
}

function linesShown(shown: readonly unknown[], { search }: Pick<TextRequest, "search">): unknown {
  return search === undefined ? shown.join(lines.separator) : shown;
}

export function noLines(request: Pick<TextRequest, "search">): SelectedContent {
  return { data: linesShown([], request), cut: false };
}

export async function readLines(downloads: SavedDownloadReader, file: DownloadedFile, request: TextRequest, signal?: AbortSignal): Promise<TextPage> {
  const { search, offset, maxItems, maxBytes } = request;
  const shaped = (line: string, at: number): unknown => search === undefined ? line : { [offsetName]: at, [lines.text]: line };
  const shown: unknown[] = [];
  let total = 0;
  let matched = 0;
  let left = maxBytes;
  let full = maxItems === 0;
  let cut = false;
  for await (const line of linesOf(downloads, file, signal)) {
    const at = total++;
    if (search !== undefined && !valueMeets(line, { contains: search })) continue;
    if (matched++ < offset || full) continue;
    const bytes = jsonBytes(shaped(line, at)) + lines.separator.length;
    if (bytes <= left) shown.push(shaped(line, at));
    else if (shown.length === 0) {
      cut = true;
      const start = fitting(line, left - jsonBytes(shaped("", at)));
      if (start !== "") shown.push(shaped(start, at));
    }
    left -= bytes;
    full = left <= 0 || shown.length >= maxItems;
  }
  return { data: linesShown(shown, request), total, matched, returned: shown.length, cut };
}

export async function receivedText(downloads: SavedDownloadReader, file: DownloadedFile, shown: boolean, signal?: AbortSignal): Promise<{ readonly body: unknown; readonly text: StoredText }> {
  const page = await readLines(downloads, file, { offset: 0, maxItems: shown ? UNLIMITED : 0, maxBytes: UNLIMITED }, signal);
  return { body: shown ? page.data : undefined, text: { lines: page.total } };
}
