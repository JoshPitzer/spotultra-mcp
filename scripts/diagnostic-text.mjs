export function interleave(parts, values) {
  return parts.map((part, index) => index < values.length ? part + values[index] : part).join("");
}
