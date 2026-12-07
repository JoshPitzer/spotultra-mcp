import { isObject } from "./json.js";

export interface MemberMatch {
  readonly name?: string;
  readonly ambiguous: boolean;
}

export function looselyNamed(key: string, names: readonly string[], declared: ReadonlySet<string>): boolean {
  return !declared.has(key) && names.some((name) => name.toLowerCase() === key.toLowerCase());
}

export function declaredNames(members: readonly { readonly name: string; readonly aliases?: readonly string[] }[]): readonly string[] {
  return members.flatMap((member) => [member.name, ...member.aliases ?? []]);
}

export function matchedMember(body: unknown, names: readonly string[], declared: ReadonlySet<string>): MemberMatch {
  if (!isObject(body)) return { ambiguous: false };
  const exact = names.filter((name) => Object.hasOwn(body, name));
  if (exact.length > 0) return exact.length === 1 ? { name: exact[0]!, ambiguous: false } : { ambiguous: true };
  const loose = Object.keys(body).filter((key) => looselyNamed(key, names, declared));
  return loose.length === 1 ? { name: loose[0]!, ambiguous: false } : { ambiguous: loose.length > 1 };
}
