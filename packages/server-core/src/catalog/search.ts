import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { distance } from "../shared/distance.js";
import { pattern } from "../shared/pattern.js";
import type { JsonObject, JsonValue } from "../shared/json.js";
import { catalogConfig } from "./config.js";
import { normalizedQuery, type StructuredQuery } from "./query.js";
import { contextOf, coreWords, fitOf, fullMatch, namesOwn, scopeOf, shapeOf, type Context, type Fit } from "./shape.js";
import { changeWords, folded, meaningful, namesOwnScope, spoken, stem, words } from "./words.js";
import type { CatalogEntry, CatalogFilters, InputSources } from "./types.js";

const { errors, search } = catalogConfig;
const worded = pattern(search.worded_value);
const pathParameter = pattern(search.path_parameter);
const filterIgnored = pattern(search.filter_ignored);

function nameKey(value: string): string {
  return folded(value).replace(filterIgnored, "");
}

function pathShape(path: string): string {
  return folded(path).replace(pathParameter, search.path_parameter_blank);
}

const scopedPath = pattern(search.twins.scoped_path);
interface Twin {
  readonly scoped: string;
  readonly own: string;
}

function twinsOf(entries: readonly CatalogEntry[]): readonly Twin[] {
  const route = (entry: CatalogEntry, path: string): string => [entry.provider, entry.host, entry.method, path].join(search.token_joiner);
  const routes = new Map(entries.map((entry) => [route(entry, entry.path), entry.id]));
  return entries.flatMap((entry) => {
    if (!scopedPath.test(entry.path)) return [];
    const own = routes.get(route(entry, entry.path.replace(scopedPath, search.twins.own_path)));
    return own === undefined ? [] : [{ scoped: entry.id, own }];
  });
}

function twinsInOrder(ordered: readonly CatalogEntry[], twins: readonly Twin[], ownScope: boolean): readonly CatalogEntry[] {
  const result = [...ordered];
  for (const twin of twins) {
    const wanted = result.findIndex((entry) => entry.id === (ownScope ? twin.own : twin.scoped));
    const other = result.findIndex((entry) => entry.id === (ownScope ? twin.scoped : twin.own));
    if (wanted < other || other < 0) continue;
    result.splice(other, 0, ...result.splice(wanted, 1));
  }
  return result;
}

export function filterCatalog(entries: readonly CatalogEntry[], filters: CatalogFilters = {}): readonly CatalogEntry[] {
  return entries.filter((entry) => (filters.provider === undefined || nameKey(entry.provider) === nameKey(filters.provider))
    && (filters.domain === undefined || nameKey(entry.domain) === nameKey(filters.domain))
    && (filters.area === undefined || nameKey(entry.area) === nameKey(filters.area))
    && (filters.effect === undefined || folded(entry.effect) === folded(filters.effect))
    && (filters.method === undefined || folded(entry.method) === folded(filters.method))
    && (filters.path === undefined || pathShape(entry.path) === pathShape(filters.path)));
}

export function catalogSummary(entry: CatalogEntry): JsonObject {
  return {
    id: entry.id, provider: entry.provider, plane: entry.plane, domain: entry.domain, area: entry.area, action: entry.action,
    capability: entry.capability, operation: entry.operation, description: entry.summary,
    method: entry.method, path: entry.path, host: entry.host, effect: entry.effect, execution_identity: entry.execution_identity,
    fixed_query: { ...entry.fixed_query },
    ...(entry.selector === undefined ? {} : { selector: entry.selector }),
    ...(entry.retired === undefined ? {} : { retired: entry.retired as unknown as JsonObject }),
    ...(entry.deprecated === undefined ? {} : { deprecated: entry.deprecated as unknown as JsonObject }),
  };
}

function deprecatedMatch(entry: CatalogEntry): JsonObject {
  return { id: entry.id, operation: entry.operation, method: entry.method, path: entry.path, deprecated: entry.deprecated as unknown as JsonObject };
}

function asksForNoChange(stems: readonly string[]): boolean {
  return !stems.some((word) => changeWords.has(word));
}

interface Searchable {
  readonly all: ReadonlySet<string>;
  readonly name: ReadonlySet<string>;
  readonly ranked: readonly { readonly words: ReadonlySet<string>; readonly weight: number }[];
}

function searchable(entry: CatalogEntry): Searchable {
  const weights = search.weights;
  const name = new Set([entry.operation, entry.capability].flatMap(words));
  const ranked = [
    { words: new Set(words(entry.action.split(search.action_separator).join(search.token_joiner))), weight: weights.action },
    { words: name, weight: weights.name },
    { words: new Set([entry.summary, ...entry.search_terms].flatMap(words)), weight: weights.summary },
    { words: new Set(words(entry.path)), weight: weights.path },
  ];
  return {
    all: new Set([...[entry.id, entry.plane, entry.method, entry.host, entry.effect, entry.execution_identity].flatMap(words), ...ranked.flatMap((field) => [...field.words])]),
    name,
    ranked,
  };
}

interface Token {
  readonly stem: string;
  readonly instead: readonly (readonly string[])[];
}

interface Rank {
  readonly index: number;
  readonly share: number;
  readonly score: number;
  readonly focus: number;
}

function holds(text: Searchable, token: Token): boolean {
  return text.all.has(token.stem) || token.instead.some((phrase) => phrase.every((word) => text.all.has(word)));
}

function weightOf(text: Searchable, token: Token): number {
  const direct = text.ranked.find((field) => field.words.has(token.stem))?.weight;
  if (direct !== undefined) return direct;
  const phrase = token.instead.find((candidate) => candidate.every((word) => text.all.has(word)));
  if (phrase === undefined) return 0;
  return Math.min(...phrase.map((word) => text.ranked.find((field) => field.words.has(word))?.weight ?? search.weights.other));
}

function rank(text: Searchable | undefined, tokens: readonly Token[], rarity: ReadonlyMap<string, number>, index: number, commonness: (word: string) => number): Rank {
  let held = 0;
  let whole = 0;
  let score = 0;
  for (const token of tokens) {
    const weight = rarity.get(token.stem)!;
    whole += weight;
    if (text === undefined || !holds(text, token)) continue;
    held += weight;
    score += weight * (weightOf(text, token) || search.weights.other);
  }
  let extra = 0;
  for (const word of text?.name ?? []) if (!tokens.some((token) => token.stem === word || token.instead.some((phrase) => phrase.includes(word)))) extra += commonness(word);
  return { index, share: whole === 0 ? (tokens.length === 0 ? 1 : 0) : held / whole, score, focus: -extra };
}

export interface ValueName {
  readonly name: string;
  readonly value: string;
}

function pageValid(offset: number, limit: number | undefined): boolean {
  return Number.isSafeInteger(offset) && offset >= 0 && (limit === undefined || Number.isSafeInteger(limit) && limit >= 1);
}

interface Lexical {
  readonly said: readonly string[];
  readonly stems: readonly string[];
  readonly tokens: readonly Token[];
  readonly unknown: string[];
  readonly suggested: readonly { readonly word: string; readonly nearest: string }[];
  readonly ranks: ReadonlyMap<string, Rank>;
  readonly found: readonly CatalogEntry[];
  readonly every: number;
}

interface Searched {
  readonly lexical: Lexical;
  readonly placed: readonly CatalogEntry[];
}

function lexicalOrder(ranks: ReadonlyMap<string, Rank>): (left: CatalogEntry, right: CatalogEntry) => number {
  return (left, right) => {
    const one = ranks.get(left.id)!;
    const two = ranks.get(right.id)!;
    return Number(two.share === 1) - Number(one.share === 1) || two.score - one.score || two.share - one.share || two.focus - one.focus || one.index - two.index;
  };
}

const noInputs: InputSources = new Map();

export function createCatalogSearch(entries: readonly CatalogEntry[], names: () => readonly ValueName[] = () => [], inputs: () => InputSources = () => noInputs): (query?: JsonValue, offset?: number, limit?: number, filters?: CatalogFilters) => Promise<JsonObject> {
  const text = new Map(entries.map((entry) => [entry.id, searchable(entry)]));
  const shapes = new Map(entries.map((entry) => [entry.id, shapeOf(entry)]));
  let contexts: { readonly from: InputSources; readonly of: ReadonlyMap<string, Context> } | undefined;
  const contextFor = (id: string): Context => {
    const from = inputs();
    if (contexts?.from !== from) {
      const areaOf = (source: string) => shapes.get(source)?.area;
      const of = new Map(entries.map((entry) => {
        const evidence = from.get(entry.id);
        return [entry.id, contextOf(evidence?.inputs ?? [], areaOf, evidence?.listScopes)] as const;
      }));
      contexts = { from, of };
    }
    return contexts.of.get(id)!;
  };
  const counts = new Map<string, number>();
  for (const entry of text.values()) for (const word of entry.all) counts.set(word, (counts.get(word) ?? 0) + 1);
  const vocabulary = [...counts.keys()];
  const twins = twinsOf(entries);
  let known: { readonly from: readonly ValueName[]; readonly pairs: readonly { readonly left: readonly string[]; readonly right: readonly string[] }[] } | undefined;
  const pairs = (): readonly { readonly left: readonly string[]; readonly right: readonly string[] }[] => {
    const from = names();
    if (known?.from !== from) known = { from, pairs: from.filter((entry) => worded.test(entry.value)).map((entry) => ({ left: words(entry.name), right: words(entry.value) })).filter((entry) => entry.left.length > 0 && entry.right.length > 0 && entry.left.join(search.token_joiner) !== entry.right.join(search.token_joiner)) };
    return known.pairs;
  };
  const nearest = (word: string): string | undefined => {
    const { max_distance: most, max_share: share, min_length: least } = search.spelling;
    if (word.length < least) return undefined;
    const allowed = Math.min(most, Math.floor(word.length * share));
    let best: { word: string; at: number; count: number } | undefined;
    for (const candidate of vocabulary) {
      const at = distance(word, candidate, allowed);
      if (at > allowed || at === 0) continue;
      const count = counts.get(candidate)!;
      if (best === undefined || at < best.at || at === best.at && count > best.count) best = { word: candidate, at, count };
    }
    return best?.word;
  };
  const lexical = (query: string, eligible: readonly CatalogEntry[]): Lexical => {
    const said = spoken(query);
    const stems = [...new Set(said.map(stem))];
    const equal = pairs();
    const instead = (token: string): (readonly string[])[] => equal.flatMap((pair) => [pair.left.includes(token) && pair.left.every((word) => stems.includes(word)) ? [pair.right] : [], pair.right.includes(token) && pair.right.every((word) => stems.includes(word)) ? [pair.left] : []].flat());
    const suggested: { word: string; nearest: string }[] = [];
    const unknown: string[] = [];
    const tokens: Token[] = [];
    for (const token of stems) {
      const other = instead(token);
      const heldBy = (candidate: Token): number => [...text.values()].filter((entry) => holds(entry, candidate)).length;
      if ((counts.get(token) ?? 0) > 0 || other.length > 0 && heldBy({ stem: token, instead: other }) > 0) { tokens.push({ stem: token, instead: other }); continue; }
      const original = said.find((word) => stem(word) === token) ?? token;
      const near = nearest(token);
      unknown.push(original);
      if (near !== undefined) suggested.push({ word: original, nearest: near });
    }
    const rarity = new Map(tokens.map((token) => { const count = token.instead.length === 0 ? counts.get(token.stem) ?? 0 : [...text.values()].filter((entry) => holds(entry, token)).length; return [token.stem, count === 0 ? 0 : Math.log(1 + entries.length / count)]; }));
    const reading = asksForNoChange(stems);
    const ranks = new Map(eligible.map((entry, index) => {
      const ranked = rank(text.get(entry.id), tokens, rarity, index, (word) => Math.log(1 + entries.length / (counts.get(word) ?? 1)));
      return [entry.id, reading && entry.effect === catalogConfig.effects.write ? { ...ranked, score: ranked.score * search.intent.changing_score_share } : ranked];
    }));
    const best = Math.max(0, ...eligible.filter((entry) => entry.deprecated === undefined).map((entry) => ranks.get(entry.id)!.share));
    const least = Math.min(search.partial.min_share, best);
    const found = tokens.length === 0 && stems.length > 0 ? [] : eligible.filter((entry) => { const share = ranks.get(entry.id)!.share; return share >= least && (share > 0 || tokens.length === 0); });
    const every = unknown.length > 0 ? 0 : found.filter((entry) => entry.deprecated === undefined && ranks.get(entry.id)!.share === 1).length;
    return { said, stems, tokens, unknown, suggested, ranks, found, every };
  };
  const textOrder = (query: string, eligible: readonly CatalogEntry[]): Searched => {
    const matches = lexical(query, eligible);
    return { lexical: matches, placed: twinsInOrder([...matches.found].sort(lexicalOrder(matches.ranks)), twins, namesOwnScope(matches.said)) };
  };
  const structuredOrder = (intent: StructuredQuery, eligible: readonly CatalogEntry[]): Searched => {
    const { fields } = search.structured;
    const action = intent[fields.action];
    const resource = intent[fields.resource];
    const scope = intent[fields.scope];
    const join = (...parts: (string | undefined)[]): string => parts.filter((part) => part !== undefined).join(search.token_joiner);
    const core = lexical(join(action, resource), eligible);
    const combined = scope === undefined ? core : lexical(join(action, resource, scope), eligible);
    const wanted = { action: action === undefined ? undefined : meaningful(action), resource: resource === undefined ? undefined : meaningful(resource), scope: scope === undefined ? undefined : scopeOf(scope) };
    const fits = new Map<string, Fit>(eligible.map((entry) => [entry.id, fitOf(shapes.get(entry.id)!, contextFor(entry.id), wanted)]));
    const resourceWords = new Set(coreWords(wanted.resource));
    const resourceTokens = core.tokens.filter((token) => resourceWords.has(token.stem));
    const pool = new Set(core.found.filter((entry) =>
      resource === undefined || resourceTokens.some((token) => holds(text.get(entry.id)!, token))));
    for (const entry of eligible) if (fits.get(entry.id)!.tier === fullMatch) pool.add(entry);
    const tie = lexicalOrder(combined.ranks);
    const ordered = [...pool].sort((left, right) => {
      const one = fits.get(left.id)!;
      const two = fits.get(right.id)!;
      return two.tier - one.tier ||
        two.resource.direct - one.resource.direct || two.resource.contextual - one.resource.contextual ||
        Number(two.exactArea) - Number(one.exactArea) ||
        two.action - one.action || Number(two.exactAction) - Number(one.exactAction) ||
        two.scope - one.scope || Number(two.containerMatch) - Number(one.containerMatch) ||
        Number(two.exactTarget) - Number(one.exactTarget) || tie(left, right);
    });
    const every = combined.unknown.length > 0 ? 0 : ordered.filter((entry) =>
      entry.deprecated === undefined && combined.ranks.get(entry.id)!.share === 1).length;
    const own = scope === undefined ? namesOwn(resource) : wanted.scope?.own === true;
    return { lexical: { ...combined, every }, placed: twinsInOrder(ordered, twins, own) };
  };
  return async (query, offset = 0, limit, filters = {}) => {
    if (!pageValid(offset, limit)) throw new ApiOperationsError(shared.codes.input_invalid, errors.page_invalid.message);
    const request = normalizedQuery(query) ?? "";
    const eligible = filterCatalog(entries, filters);
    const { lexical: searched, placed } = typeof request === "string" ? textOrder(request, eligible) : structuredOrder(request, eligible);
    const { said, stems, tokens, unknown, suggested, every } = searched;
    const offered = placed.filter((entry) => entry.deprecated === undefined);
    const withheld = placed.filter((entry) => entry.deprecated !== undefined);
    const matched = [...offered.filter((entry) => entry.retired === undefined), ...offered.filter((entry) => entry.retired !== undefined)];
    const page = matched.slice(offset, limit === undefined ? undefined : offset + limit);
    const items = page.map(catalogSummary);
    const next = offset + items.length;
    const scarce = every > 0 || tokens.length < search.partial.min_words_for_least || page.length === 0 ? undefined : tokens.map((token) => ({ token, count: page.filter((entry) => holds(text.get(entry.id)!, token)).length })).sort((left, right) => left.count - right.count)[0];
    const scarceWord = scarce === undefined || scarce.count === page.length ? undefined : said.find((word) => stem(word) === scarce.token.stem) ?? scarce.token.stem;
    return {
      query: typeof request === "string" ? request : { ...request }, filters: { ...filters }, total: matched.length,
      ...(stems.length === 0 ? {} : {
        holding_every_word: every,
        ...(unknown.length === 0 ? {} : { words_in_no_operation: unknown }),
        ...(suggested.length === 0 ? {} : { suggested_words: suggested.map((entry) => ({ word: entry.word, suggestion: entry.nearest, says: search.texts.suggested })) }),
        ...(scarceWord === undefined ? {} : { least_held_word: { word: scarceWord, held_by: scarce!.count, of: page.length, says: search.texts.least_held } }),
      }),
      offset, ...(limit === undefined ? {} : { limit }), items, next_offset: next < matched.length ? next : null,
      ...(withheld.length === 0 ? {} : { deprecated_matches: { says: search.texts.deprecated, operations: withheld.map(deprecatedMatch) } }),
    };
  };
}
