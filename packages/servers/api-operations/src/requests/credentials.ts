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
    const bytes = typeof name === "string" && bindingName.test(name) ? bindings?.resolve(name) : null;
    if (!bytes?.length || bytes.length > member.credentialInput.maxDecodedBytes) throw new RequestCompositionError(errors.credential_binding_unavailable);
    resolved.push({ path: member.name, bytes: Uint8Array.from(bytes), binding: name as string });
  }
  return Object.freeze(resolved);
}
