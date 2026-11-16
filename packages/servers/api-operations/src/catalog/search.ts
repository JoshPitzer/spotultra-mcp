import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { pattern } from "../shared/pattern.js";
import type { JsonObject } from "../shared/json.js";
import { catalogConfig } from "./config.js";
import type { CatalogEntry, CatalogFilters } from "./types.js";

const { errors, limits, search } = catalogConfig;
const tokenSeparator = pattern(search.token_separator);

const boundaries = search.word_boundaries.map(pattern);

function normalized(value: string): string {
  return value.normalize(shared.text.normalization).toLowerCase().replace(tokenSeparator, search.token_joiner).trim();
}

function stem(word: string): string {
  const { doubled_after: doubled, endings, min_stem_length: least, silent_ending: silent } = search.forms;
  for (const ending of endings) {
    if (!word.endsWith(ending.end) || word.length - ending.end.length < least) continue;
    let base = word.slice(0, word.length - ending.end.length) + ending.put;
    if (doubled.includes(ending.end) && base.length > least && base.slice(0, -1).endsWith(base.slice(-1))) base = base.slice(0, -1);
    return base.length > least && base.endsWith(silent) ? base.slice(0, -silent.length) : base;
  }
  return word;
}

function spoken(value: string): string[] {
  let text = value.normalize(shared.text.normalization);
  for (const boundary of boundaries) text = text.replace(boundary, search.boundary_replacement);
  return normalized(text).split(search.token_joiner).filter(Boolean);
}

function words(value: string): string[] {
  return spoken(value).map(stem);
}

export function filterCatalog(entries: readonly CatalogEntry[], filters: CatalogFilters = {}): readonly CatalogEntry[] {
  return entries.filter((entry) => (filters.provider === undefined || entry.provider === filters.provider)
    && (filters.domain === undefined || entry.domain === filters.domain)
    && (filters.area === undefined || entry.area === filters.area)
    && (filters.effect === undefined || entry.effect === filters.effect)
    && (filters.method === undefined || entry.method === filters.method.toUpperCase())
    && (filters.path === undefined || entry.path === filters.path));
}

export function catalogSummary(entry: CatalogEntry): JsonObject {
  return {
    id: entry.id, provider: entry.provider, plane: entry.plane, domain: entry.domain, area: entry.area, action: entry.action,
    capability: entry.capability, operation: entry.operation, description: entry.summary,
    method: entry.method, path: entry.path, host: entry.host, effect: entry.effect, execution_identity: entry.execution_identity,
    contract_sha256: entry.contract_sha256, fixed_query: { ...entry.fixed_query },
    ...(entry.selector === undefined ? {} : { selector: entry.selector }),
    ...(entry.retired === undefined ? {} : { retired: entry.retired as unknown as JsonObject }),
  };
}

interface Searchable {
  readonly all: ReadonlySet<string>;
  readonly ranked: readonly { readonly words: ReadonlySet<string>; readonly weight: number }[];
}

function searchable(entry: CatalogEntry): Searchable {
  const weights = search.weights;
  const ranked = [
    { words: new Set([entry.operation, entry.capability].flatMap(words)), weight: weights.name },
    { words: new Set([entry.summary, ...entry.search_terms].flatMap(words)), weight: weights.summary },
    { words: new Set(words(entry.path)), weight: weights.path },
  ];
  return {
    all: new Set([...[entry.id, entry.plane, entry.method, entry.host, entry.effect, entry.execution_identity].flatMap(words), ...ranked.flatMap((field) => [...field.words])]),
    ranked,
  };
}

interface Rank {
  readonly index: number;
  readonly share: number;
  readonly score: number;
}

function rank(text: Searchable | undefined, tokens: readonly string[], rarity: ReadonlyMap<string, number>, index: number): Rank {
  let held = 0;
  let whole = 0;
  let score = 0;
  for (const token of tokens) {
    const weight = rarity.get(token)!;
    whole += weight;
    if (text === undefined || !text.all.has(token)) continue;
    held += weight;
    score += weight * (text.ranked.find((field) => field.words.has(token))?.weight ?? search.weights.other);
  }
  return { index, share: whole === 0 ? (tokens.length === 0 ? 1 : 0) : held / whole, score };
}

function pageValid(offset: number, limit: number): boolean {
  return Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= limits.max_page_size;
}

export function createCatalogSearch(entries: readonly CatalogEntry[]): (query?: string, offset?: number, limit?: number, filters?: CatalogFilters) => Promise<JsonObject> {
  const text = new Map(entries.map((entry) => [entry.id, searchable(entry)]));
  const counts = new Map<string, number>();
  for (const entry of text.values()) for (const word of entry.all) counts.set(word, (counts.get(word) ?? 0) + 1);
  const frequency = (token: string): number => counts.get(token) ?? 0;
  return async (query = "", offset = 0, limit = limits.default_page_size, filters = {}) => {
    if (typeof query !== "string" || !pageValid(offset, limit)) throw new ApiOperationsError(shared.codes.input_invalid, errors.page_invalid.message);
    const said = spoken(query);
    const tokens = [...new Set(said.map(stem))];
    const candidates = filterCatalog(entries, filters);
    const rarity = new Map(tokens.map((token) => [token, frequency(token) === 0 ? 0 : Math.log(1 + entries.length / frequency(token))]));
    const ranks = new Map(candidates.map((entry, index) => [entry.id, rank(text.get(entry.id), tokens, rarity, index)]));
    const found = candidates.filter((entry) => ranks.get(entry.id)!.share >= search.partial.min_share);
    const every = found.filter((entry) => ranks.get(entry.id)!.share === 1).length;
    const unknown = [...new Set(said.filter((word) => frequency(stem(word)) === 0))];
    const ordered = [...found].sort((left, right) => ranks.get(right.id)!.share - ranks.get(left.id)!.share || ranks.get(right.id)!.score - ranks.get(left.id)!.score || ranks.get(left.id)!.index - ranks.get(right.id)!.index);
    const matched = [...ordered.filter((entry) => entry.retired === undefined), ...ordered.filter((entry) => entry.retired !== undefined)];
    const items = matched.slice(offset, offset + limit).map(catalogSummary);
    const next = offset + items.length;
    return { query, filters: { ...filters }, total: matched.length, ...(tokens.length === 0 ? {} : { holding_every_word: every, ...(unknown.length === 0 ? {} : { words_in_no_operation: unknown }) }), offset, limit, items, next_offset: next < matched.length ? next : null };
  };
}
