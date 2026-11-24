export function interleave(parts: readonly string[], values: readonly string[]): string {
  return parts.map((part, index) => index < values.length ? part + values[index] : part).join("");
}
