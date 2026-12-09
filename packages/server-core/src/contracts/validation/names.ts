import type { ContractValidationContext } from "./options.js";
import { shared } from "../../shared/config.js";
import { validationConfig } from "./config.js";
import { MEMBER_SEPARATOR, RESERVED_MEMBER_NAMES, memberPath } from "../../shared/addresses.js";
import { PATTERNS } from "../schema/vocabulary.js";
import { CHECKS, fail } from "./errors.js";
import { utf8Bytes } from "./json.js";

const OPERATION_PATH = validationConfig.syntax.operation_path;

export function validateOperationPath(context: ContractValidationContext, path: string): void {
  if (!path.startsWith(shared.paths.separator) || utf8Bytes(path) > context.limits.maxPathBytes) {
    fail();
  }
  if (OPERATION_PATH.forbidden_second_characters.includes(path.charAt(1))) {
    fail();
  }
  if (PATTERNS.forbidden_path_characters.test(path)) {
    fail();
  }
  if (PATTERNS.invalid_percent_escape.test(path)) {
    fail();
  }
}

export function validateName(context: ContractValidationContext, name: string): void {
  if (name.length === 0 || utf8Bytes(name) > context.limits.maxNameBytes) {
    fail();
  }
  if (PATTERNS.unsafe_name_characters.test(name)) {
    fail();
  }
  const segments = name.split(MEMBER_SEPARATOR);
  for (const segment of segments) {
    if (segment.length === 0) {
      fail();
    }
    if (RESERVED_MEMBER_NAMES.has(segment)) {
      fail();
    }
  }
}

export function namePrefixes(name: string): readonly string[] {
  const segments = name.split(MEMBER_SEPARATOR);
  const prefixes: string[] = [];
  let current = "";
  for (const segment of segments) {
    current = current.length === 0 ? segment : memberPath(current, segment);
    prefixes.push(current);
  }
  return prefixes;
}

export function registerMemberName(name: string, seenNames: Set<string>, seenPrefixes: Set<string>): void {
  const prefixes = namePrefixes(name);
  if (seenNames.has(name) || seenPrefixes.has(name)) {
    fail(CHECKS.member_name_repeated, name);
  }
  for (let index = 0; index < prefixes.length - 1; index += 1) {
    if (seenNames.has(prefixes[index] as string)) {
      fail();
    }
  }
  seenNames.add(name);
  for (const prefix of prefixes) {
    seenPrefixes.add(prefix);
  }
}
