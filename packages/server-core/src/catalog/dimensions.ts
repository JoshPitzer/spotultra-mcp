import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { interleave } from "../shared/interleave.js";
import type { JsonValue } from "../shared/json.js";
import { catalogConfig } from "./config.js";
import { words } from "./words.js";

const { errors, search } = catalogConfig;
const { names, list_separator: listSeparator } = search.dimensions;
const accepted = names.join(listSeparator);

export type DimensionValue = string | null;

export type Dimensions = Readonly<Record<string, DimensionValue>>;

export interface DimensionNote<Value> {
  readonly dimension: string;
  readonly value: Value;
}

interface AskedDimensions {
  readonly given: Readonly<Record<string, JsonValue>>;
  readonly usable: Dimensions;
  readonly unused: readonly DimensionNote<JsonValue>[];
}

function usableValue(member: JsonValue): DimensionValue | undefined {
  if (member === null) return null;
  if (typeof member !== "string") return undefined;
  const text = member.trim();
  return words(text).length === 0 ? undefined : text;
}

export function parsedDimensions(value: JsonValue | undefined): AskedDimensions | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length !== names.length) {
    throw new ApiOperationsError(shared.codes.input_invalid, interleave(errors.dimensions_not_list.message_parts, [String(names.length), accepted]));
  }
  const given: [string, JsonValue][] = [];
  const usable: [string, DimensionValue][] = [];
  const unused: DimensionNote<JsonValue>[] = [];
  value.forEach((member, index) => {
    const dimension = names[index]!;
    const kept = usableValue(member);
    given.push([dimension, typeof member === "string" ? member.trim() : member]);
    if (kept === undefined) unused.push({ dimension, value: member });
    else usable.push([dimension, kept]);
  });
  return Object.freeze({ given: Object.fromEntries(given), usable: Object.fromEntries(usable), unused });
}
