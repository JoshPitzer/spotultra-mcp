import { isPlainJsonObject, type LoadedOperationContract, readOwnDataValue } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { ARRAY_SUFFIX, LOCATIONS, MEMBER_SEPARATOR, address, arrayPart, indexPrefix } from "../shared/addresses.js";
import { requestsConfig } from "./config.js";
import { dataKeys } from "./json.js";
import { RequestCompositionError, type SensitiveInputBindings } from "./types.js";

const errors = requestsConfig.errors;
const controlCharacters = pattern(shared.patterns.control_characters);
const bindingName = pattern(requestsConfig.credentials.binding_name);
const literal = requestsConfig.credentials.literal;
const secretMember = pattern(literal.secret_member);
const entryLists: ReadonlySet<string> = new Set(literal.entry_lists);
const entryLabels: ReadonlySet<string> = new Set(literal.entry_labels);
const insignificant: ReadonlySet<string> = new Set(literal.json.whitespace);
const textEncoding = shared.text.encoding as BufferEncoding;

export interface ResolvedCredential {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly binding: string;
}

function pathValues(values: object, path: string): readonly unknown[] {
  const candidates = dataKeys(values).filter((key) => path === key || path.startsWith(key + MEMBER_SEPARATOR) || path.startsWith(indexPrefix(key))).sort((a, b) => b.length - a.length);
  for (const key of candidates) {
    const root = readOwnDataValue(values, key).value;
    let suffix = path.slice(key.length);
    let level: unknown[] = [root];
    if (suffix.startsWith(ARRAY_SUFFIX)) { level = Array.isArray(root) ? root : [root]; suffix = suffix.slice(ARRAY_SUFFIX.length); }
    if (suffix.startsWith(MEMBER_SEPARATOR)) suffix = suffix.slice(MEMBER_SEPARATOR.length);
    if (!suffix) return level;
    const segments = suffix.split(MEMBER_SEPARATOR);
    for (let index = 0; index < segments.length; index += 1) {
      const { array, name } = arrayPart(segments[index]!);
      const remaining = segments.slice(index).join(MEMBER_SEPARATOR);
      const next: unknown[] = [];
      let flat = false;
      for (const container of level) {
        if (!isPlainJsonObject(container)) continue;
        const flattened = remaining.includes(ARRAY_SUFFIX) ? { present: false, value: undefined } : readOwnDataValue(container, remaining);
        const found = flattened.present ? flattened : readOwnDataValue(container, name);
        if (!found.present) continue;
        if (flattened.present) { next.push(found.value); flat = true; }
        else if (array && Array.isArray(found.value)) next.push(...found.value);
        else next.push(found.value);
      }
      level = next;
      if (flat) break;
    }
    if (level.length) return level;
  }
  return [];
}

function empty(value: unknown): boolean {
  return value === null || value === "" || Array.isArray(value) && value.length === 0 || isPlainJsonObject(value) && dataKeys(value).length === 0;
}

function compact(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const character of text) {
    if (inString) {
      out += character;
      if (escaped) escaped = false;
      else if (character === literal.json.escape) escaped = true;
      else if (character === literal.json.quote) inString = false;
    } else if (!insignificant.has(character)) {
      if (character === literal.json.quote) inString = true;
      out += character;
    }
  }
  return out;
}

function secretFreeEntry(entry: unknown): boolean {
  if (!isPlainJsonObject(entry)) return false;
  return dataKeys(entry).every((key) => {
    const value = readOwnDataValue(entry, key).value;
    if (key === literal.entry_label) return typeof value === "string" && entryLabels.has(value);
    if (key === literal.entry_value) return empty(value);
    return false;
  });
}

export function secretFreeCredential(value: unknown, maxBytes: number): boolean {
  if (typeof value !== "string" || Buffer.byteLength(value, textEncoding) > maxBytes) return false;
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { return false; }
  if (!isPlainJsonObject(parsed) || JSON.stringify(parsed) !== compact(value)) return false;
  return dataKeys(parsed).every((key) => {
    const member = readOwnDataValue(parsed, key).value;
    if (entryLists.has(key)) return member === null || member === "" || Array.isArray(member) && member.every(secretFreeEntry);
    return secretMember.test(key) && empty(member);
  });
}

export function validateCredentialInputs(contract: LoadedOperationContract, values: Record<string, unknown>): void {
  const unsupported = contract.unsupportedCredentialInputs ?? [];
  if (unsupported.some((entry) => entry.required || pathValues(values, entry.path).length > 0)) throw new RequestCompositionError(errors.sensitive_input_unsupported);
  for (const path of contract.conditionalCredentialInputPaths ?? []) {
    for (const value of pathValues(values, path)) {
      if (typeof value !== "string" || value !== value.trim() || controlCharacters.test(value)) throw new RequestCompositionError(errors.sensitive_input_unsupported);
      try {
        const uri = new URL(value);
        if (uri.protocol !== shared.http.scheme || !uri.hostname || uri.username || uri.password || uri.search || uri.hash) throw new Error();
      } catch { throw new RequestCompositionError(errors.sensitive_input_unsupported); }
    }
  }
}

export function resolveCredentials(contract: LoadedOperationContract, values: Record<string, unknown>, bindings?: SensitiveInputBindings): readonly ResolvedCredential[] {
  const resolved: ResolvedCredential[] = [];
  for (const member of contract.body?.members ?? []) {
    if (!member.credentialInput) continue;
    const found = readOwnDataValue(values, address(LOCATIONS.body, member.name));
    if (!found.present && !member.required) continue;
    const name = found.value;
    if (found.present && !(typeof name === "string" && bindingName.test(name)) && secretFreeCredential(name, member.credentialInput.maxDecodedBytes)) continue;
    const bytes = typeof name === "string" && bindingName.test(name) ? bindings?.resolve(name) : null;
    if (!bytes?.length || bytes.length > member.credentialInput.maxDecodedBytes) throw new RequestCompositionError(errors.credential_binding_unavailable);
    resolved.push({ path: member.name, bytes: Uint8Array.from(bytes), binding: name as string });
  }
  return Object.freeze(resolved);
}
