import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { catalogConfig } from "./config.js";

const { search } = catalogConfig;
const tokenSeparator = pattern(search.token_separator);
const boundaries = search.word_boundaries.map(pattern);

export function folded(value: string): string {
  return value.normalize(shared.text.normalization).toLowerCase();
}

function normalized(value: string): string {
  return value.normalize(shared.text.normalization).toLowerCase().replace(tokenSeparator, search.token_joiner).trim();
}

export function stem(word: string): string {
  const { doubled_after: doubled, endings, min_stem_length: least, silent_ending: silent } = search.forms;
  for (const ending of endings) {
    if (!word.endsWith(ending.end) || word.length - ending.end.length < least) continue;
    let base = word.slice(0, word.length - ending.end.length) + ending.put;
    if (doubled.includes(ending.end) && base.length > least && base.slice(0, -1).endsWith(base.slice(-1))) base = base.slice(0, -1);
    return base.length > least && base.endsWith(silent) ? base.slice(0, -silent.length) : base;
  }
  return word;
}

export function spoken(value: string): string[] {
  let text = value.normalize(shared.text.normalization);
  for (const boundary of boundaries) text = text.replace(boundary, search.boundary_replacement);
  return normalized(text).split(search.token_joiner).filter(Boolean);
}

export function words(value: string): string[] {
  return spoken(value).map(stem);
}

export const changeWords = new Set(words(search.intent.change_words));

const ownScopePhrases = search.twins.own_scope_phrases.map((phrase) => ({ words: words(phrase), fused: stem(spoken(phrase).reduce((whole, part) => whole + part)) }));

export function namesOwnScope(said: readonly string[]): boolean {
  const sequence = said.map(stem);
  return ownScopePhrases.some((phrase) => sequence.includes(phrase.fused)
    || sequence.some((_, start) => phrase.words.every((word, offset) => sequence[start + offset] === word)));
}

const fillerWords = new Set(words(search.structured.filler_words));

export function meaningful(text: string): string[] | undefined {
  const kept = words(text).filter((word) => !fillerWords.has(word));
  return kept.length === 0 ? undefined : kept;
}
