import { catalogConfig } from "./config.js";
import type { Dimensions, DimensionValue } from "./dimensions.js";
import { valueWords, type CatalogLabels, type DimensionLabels } from "./labels.js";
import type { CatalogEntry } from "./types.js";

const { admission_slack: admissionSlack } = catalogConfig.search.dimensions;

interface Wanted {
  readonly dimension: string;
  readonly value: DimensionValue;
  readonly words: ReadonlySet<string> | null;
}

export interface UnheldValue {
  readonly dimension: string;
  readonly value: DimensionValue;
}

export interface DimensionMatches {
  readonly placed: readonly CatalogEntry[];
  readonly unheld: readonly UnheldValue[];
}

function closeness(labels: DimensionLabels | undefined, wanted: Wanted): number {
  const entry = labels?.get(wanted.dimension);
  if (entry === undefined) return 0;
  if (wanted.words === null) return Number(entry.null);
  if (wanted.words.size === 0) return 0;
  let found = 0;
  for (const word of wanted.words) if (entry.words.has(word)) found += 1;
  return found / wanted.words.size;
}

export function matchDimensions(dimensions: Dimensions, eligible: readonly CatalogEntry[], labels: CatalogLabels): DimensionMatches {
  const wanted = Object.entries(dimensions).map(([dimension, value]) => ({ dimension, value, words: value === null ? null : valueWords(value) }));
  const scores = new Map(eligible.map((entry) => {
    const own = labels.get(entry.id);
    return [entry.id, wanted.reduce((sum, value) => sum + closeness(own, value), 0)];
  }));
  const score = (entry: CatalogEntry): number => scores.get(entry.id)!;
  const best = Math.max(0, ...eligible.filter((entry) => entry.deprecated === undefined).map(score));
  const placed = eligible.filter((entry) => score(entry) > 0 && score(entry) >= best - admissionSlack).sort((left, right) => score(right) - score(left));
  const unheld = wanted.filter((value) => !eligible.some((entry) => closeness(labels.get(entry.id), value) > 0)).map(({ dimension, value }) => ({ dimension, value }));
  return { placed, unheld };
}
