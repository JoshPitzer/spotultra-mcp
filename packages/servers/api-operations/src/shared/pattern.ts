export interface PatternSource {
  readonly source: string;
  readonly flags: string;
}

export function pattern(entry: PatternSource): RegExp {
  return new RegExp(entry.source, entry.flags);
}
