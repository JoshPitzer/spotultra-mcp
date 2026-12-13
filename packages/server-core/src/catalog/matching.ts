import { catalogConfig } from "./config.js";
import type { DimensionNote, Dimensions, DimensionValue } from "./dimensions.js";
import type { CatalogLabels, DimensionLabels } from "./labels.js";
import { valueWords } from "./words.js";
import type { CatalogEntry } from "./types.js";

const { admission_share: admissionShare, dice_scale: diceScale, weights } = catalogConfig.search.dimensions;
const weightOf: Readonly<Record<string, number>> = weights;

interface Wanted {
  readonly dimension: string;
  readonly value: DimensionValue;
  readonly words: ReadonlySet<string> | null;
}

export interface DimensionMatches {
  readonly placed: readonly CatalogEntry[];
  readonly unheld: readonly DimensionNote<DimensionValue>[];
}

function dice(one: ReadonlySet<string>, two: ReadonlySet<string>): number {
  let shared = 0;
  for (const word of one) if (two.has(word)) shared += 1;
  return diceScale * shared / (one.size + two.size);
}

function closeness(labels: DimensionLabels | undefined, wanted: Wanted): number {
  const entry = labels?.get(wanted.dimension);
  if (entry === undefined) return 0;
  const words = wanted.words;
  if (words === null) return Number(entry.null);
  return Math.max(0, ...entry.values.map((value) => dice(words, value)));
}

export function matchDimensions(dimensions: Dimensions, eligible: readonly CatalogEntry[], labels: CatalogLabels): DimensionMatches {
  const wanted = Object.entries(dimensions).map(([dimension, value]) => ({ dimension, value, words: value === null ? null : valueWords(value) }));
  const scores = new Map(eligible.map((entry) => {
    const own = labels.get(entry.id);
    return [entry.id, wanted.reduce((sum, value) => sum + weightOf[value.dimension]! * closeness(own, value), 0)];
  }));
  const score = (entry: CatalogEntry): number => scores.get(entry.id)!;
  const best = Math.max(0, ...eligible.filter((entry) => entry.deprecated === undefined).map(score));
  const placed = eligible.filter((entry) => score(entry) > 0 && score(entry) >= best * admissionShare).sort((left, right) => score(right) - score(left));
  const unheld = wanted.filter((value) => !eligible.some((entry) => closeness(labels.get(entry.id), value) > 0)).map(({ dimension, value }) => ({ dimension, value }));
  return { placed, unheld };
}
