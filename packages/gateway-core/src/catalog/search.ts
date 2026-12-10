import { catalogConfig } from "./config.js";

const { search } = catalogConfig;
const TERM_SEPARATOR = new RegExp(search.term_separator.source, search.term_separator.flags);
const COMPACT_STRIP = new RegExp(search.compact_strip.source, search.compact_strip.flags);

export function queryTerms(query: string | undefined): string[] {
  return (query ?? "").normalize(search.normalization).toLowerCase().trim().split(TERM_SEPARATOR).filter(Boolean);
}

export function compact(text: string): string {
  return text.normalize(search.normalization).toLowerCase().replace(COMPACT_STRIP, "");
}
