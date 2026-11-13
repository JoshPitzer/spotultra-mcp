import { shared } from "../../shared/config.js";
import { pattern } from "../../shared/pattern.js";
import type { RequestSection } from "../model/types.js";
import { PATTERNS } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";

const PATH_PLACEHOLDER = pattern(shared.patterns.path_placeholder);

export function validateSchema3RequestIdentity(
  path: string,
  pathParameters: RequestSection | null,
  queryParameters: RequestSection | null,
): void {
  try {decodeURI(path);} catch {fail();}
  const placeholders = [...path.matchAll(PATH_PLACEHOLDER)].map((match) => match[1] as string);
  if (new Set(placeholders).size !== placeholders.length || PATTERNS.path_brace.test(path.replace(PATH_PLACEHOLDER, ""))) {fail();}
  const declared = pathParameters?.members.map((member) => member.name) ?? [];
  if (declared.length !== placeholders.length || declared.some((name) => !placeholders.includes(name))) {fail();}
  const pathNames = new Set(declared);
  if ((queryParameters?.members ?? []).some((member) => pathNames.has(member.name))) {fail();}
}
