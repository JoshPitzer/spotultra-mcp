import { KEYS, interleave, isFieldPart, isLiteralPart, type DefaultPart, type FieldPart } from "@spotultra/server-core";
import { RunStop } from "./run-errors.js";
import { runsConfig } from "./config.js";

const { codes, texts } = runsConfig;

type JoinedParts =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "waiting" }
  | { readonly kind: "lacks"; readonly fields: readonly FieldPart[] };

export const joinedKinds = codes.joined_parts as { readonly [K in JoinedParts["kind"]]: K };

interface PartValues {
  readonly input: (part: string) => unknown;
  readonly field?: (part: FieldPart) => unknown;
}

function partText(ref: string, name: string, value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") throw new RunStop(codes.stop_reasons.joined_part_not_scalar, interleave(texts.joined_part_not_scalar, [ref, name]));
  return String(value);
}

function absent(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

export function joinParts(ref: string, parts: readonly DefaultPart[], separator: string, values: PartValues): JoinedParts {
  const joined: string[] = [];
  const dropped: FieldPart[] = [];
  for (const part of parts) {
    if (isLiteralPart(part)) { joined.push(part[KEYS.literal]); continue; }
    if (isFieldPart(part)) {
      const value = values.field?.(part);
      if (absent(value) && part[KEYS.optional] === true) { dropped.push(part); continue; }
      if (absent(value)) return { kind: joinedKinds.lacks, fields: [part] };
      joined.push(partText(ref, part[KEYS.field], value));
      continue;
    }
    const value = values.input(part);
    if (value === undefined || value === null) return { kind: joinedKinds.waiting };
    joined.push(partText(ref, part, value));
  }
  return joined.length ? { kind: joinedKinds.text, text: joined.join(separator) } : { kind: joinedKinds.lacks, fields: dropped };
}
