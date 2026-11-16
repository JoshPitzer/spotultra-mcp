import { ARRAY_SUFFIX, LOCATIONS, MEMBER_SEPARATOR, locationPrefix } from "./addresses.js";

export interface SelectResolution {
  readonly paths: readonly string[];
  readonly unknown: readonly string[];
}

function under(selectable: readonly string[], address: string): readonly string[] {
  return selectable.filter((path) => path === address || path.startsWith(address + MEMBER_SEPARATOR) || path.startsWith(address + ARRAY_SUFFIX));
}

function collections(selectable: readonly string[]): readonly string[] {
  const found = new Set<string>();
  for (const path of selectable) {
    for (let at = path.indexOf(ARRAY_SUFFIX); at >= 0; at = path.indexOf(ARRAY_SUFFIX, at + ARRAY_SUFFIX.length)) found.add(path.slice(0, at + ARRAY_SUFFIX.length));
  }
  return [...found].sort((left, right) => left.length - right.length);
}

export function resolveSelect(selectable: readonly string[], given: readonly string[]): SelectResolution {
  const lists = collections(selectable);
  const paths = new Set<string>();
  const unknown: string[] = [];
  for (const entry of given) {
    const candidates = [entry, locationPrefix(LOCATIONS.response) + entry, ...lists.map((list) => list + MEMBER_SEPARATOR + entry)];
    const found = candidates.map((candidate) => under(selectable, candidate)).find((matches) => matches.length > 0);
    if (found === undefined) unknown.push(entry);
    else for (const path of found) paths.add(path);
  }
  return { paths: [...paths], unknown };
}
