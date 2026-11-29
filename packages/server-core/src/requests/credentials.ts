import { contractsConfig } from "../contracts/config.js";
import { isPlainJsonObject, type LoadedOperationContract, readOwnDataValue } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import type { JsonObject } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import { ARRAY_SUFFIX, LOCATIONS, LOCATION_SEPARATOR, MEMBER_SEPARATOR, address, arrayPart, indexPrefix } from "../shared/addresses.js";
import { requestsConfig } from "./config.js";
import { dataKeys } from "./json.js";
import { RequestCompositionError, type RequestViolation, type SensitiveInputBindings, type StandIn } from "./types.js";

const errors = requestsConfig.errors;
const secrets = requestsConfig.secrets;
const controlCharacters = pattern(shared.patterns.control_characters);
const bindingName = pattern(requestsConfig.credentials.binding_name);
const literal = requestsConfig.credentials.literal;
const secretMember = pattern(literal.secret_member);
const entryLists: ReadonlySet<string> = new Set(literal.entry_lists);
const entryLabels: ReadonlySet<string> = new Set(literal.entry_labels);
const insignificant: ReadonlySet<string> = new Set(literal.json.whitespace);
const textEncoding = shared.text.encoding as BufferEncoding;
const credentialModes = contractsConfig.grammar.credential_modes;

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
        else if (array && Array.isArray(found.value)) {
          for (const item of found.value) next.push(item);
        } else next.push(found.value);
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
  if (empty(value)) return true;
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { return false; }
  if (!isPlainJsonObject(parsed) || JSON.stringify(parsed) !== compact(value)) return false;
  return dataKeys(parsed).every((key) => {
    const member = readOwnDataValue(parsed, key).value;
    if (entryLists.has(key)) return member === null || member === "" || Array.isArray(member) && member.every(secretFreeEntry);
    return secretMember.test(key) && empty(member);
  });
}

function heldContent(value: unknown, standIns: ReadonlyMap<string, StandIn> | undefined): unknown {
  const standIn = typeof value === "string" ? standIns?.get(value) : undefined;
  return standIn === undefined ? value : standIn.text();
}

function unavailable(path: string): RequestViolation {
  return { key: path, path: path.slice(path.indexOf(LOCATION_SEPARATOR) + LOCATION_SEPARATOR.length), code: requestsConfig.violations.codes.spooled_unavailable };
}

export function validateCredentialInputs(contract: LoadedOperationContract, values: Record<string, unknown>, standIns?: ReadonlyMap<string, StandIn>): void {
  const unsupported = contract.unsupportedCredentialInputs ?? [];
  if (unsupported.some((entry) => entry.required || pathValues(values, entry.path).length > 0)) throw new RequestCompositionError(errors.sensitive_input_unsupported);
  for (const path of contract.conditionalCredentialInputPaths ?? []) {
    for (const given of pathValues(values, path)) {
      const value = heldContent(given, standIns);
      if (value === undefined) throw new RequestCompositionError(errors.compose_refused, [unavailable(path)], requestsConfig.spooled.unavailable);
      if (typeof value !== "string" || value !== value.trim() || controlCharacters.test(value)) throw new RequestCompositionError(errors.sensitive_input_unsupported);
      try {
        const uri = new URL(value);
        if (uri.protocol !== shared.http.scheme || !uri.hostname || uri.username || uri.password || uri.search || uri.hash) throw new Error();
      } catch { throw new RequestCompositionError(errors.sensitive_input_unsupported); }
    }
  }
}

function uriCarriesSecret(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const uri = new URL(value);
    return [uri.username, uri.password, uri.search].some((part) => part.length > 0);
  } catch { return false; }
}

export function secretGiven(contract: LoadedOperationContract, values: object, standIns?: ReadonlyMap<string, StandIn>): RequestViolation | undefined {
  const withheld = (contract.unsupportedCredentialInputs ?? []).map((entry) => entry.path).filter((path) => pathValues(values, path).length > 0);
  const conditional = (contract.conditionalCredentialInputPaths ?? []).filter((path) => pathValues(values, path).flat().map((value) => heldContent(value, standIns)).some(uriCarriesSecret));
  const key = [...withheld, ...conditional][0];
  return key === undefined ? undefined : { key, path: key.slice(key.indexOf(LOCATION_SEPARATOR) + LOCATION_SEPARATOR.length), code: requestsConfig.violations.codes.secret_refused };
}

export function secretGuidance(): JsonObject {
  const { guidance, reply } = secrets;
  return { [reply.guidance]: { [reply.instruction]: guidance.instruction.join(guidance.address), [reply.address]: guidance.address } };
}

export interface SecretInput {
  readonly key: string;
  readonly when: string;
}

export function secretInputs(contract: LoadedOperationContract): readonly SecretInput[] {
  const { when } = secrets.inputs;
  return [
    ...(contract.unsupportedCredentialInputs ?? []).map((entry) => ({ key: entry.path, when: when.always })),
    ...(contract.conditionalCredentialInputPaths ?? []).map((key) => ({ key, when: when.address })),
  ];
}

export function secretInputsNotice(entries: readonly SecretInput[], named: string = secrets.reply.key): JsonObject {
  if (!entries.length) return {};
  const { inputs, guidance, reply } = secrets;
  const members = entries.map((entry) => ({ [named]: entry.key, [reply.when]: entry.when }));
  return { [reply.secret_inputs]: { [reply.members]: members, [reply.instruction]: inputs.instruction.join(guidance.address), [reply.address]: guidance.address } };
}

export function secretInputMark(when: string): JsonObject {
  const { inputs, reply } = secrets;
  return { [reply.secret_input]: { [reply.when]: when, [reply.says]: inputs.marked.join(reply.secret_inputs) } };
}

export function refuseSecrets(contract: LoadedOperationContract, values: object, standIns?: ReadonlyMap<string, StandIn>): void {
  const found = secretGiven(contract, values, standIns);
  if (found === undefined) return;
  const [before, between, after] = secrets.refused_message;
  throw new RequestCompositionError(errors.sensitive_input_unsupported, [found], [before, found.key, between, secrets.refused, after].join(""), secretGuidance());
}

function isBindingName(value: string): boolean {
  return value.length <= requestsConfig.credentials.binding_name_max_bytes && bindingName.test(value);
}

function literalCredential(value: unknown, maxBytes: number): boolean {
  return !(typeof value === "string" && isBindingName(value)) && secretFreeCredential(value, maxBytes);
}

function boundCredential(value: unknown, maxBytes: number, bindings?: SensitiveInputBindings): Uint8Array | null {
  const bytes = typeof value === "string" && isBindingName(value) ? bindings?.resolve(value) : null;
  return bytes?.length && bytes.length <= maxBytes ? bytes : null;
}

function refusal(key: string): string {
  const [before, between, after] = requestsConfig.credentials.refused_message;
  return [before, key, between, requestsConfig.credentials.refused, after].join("");
}

export function credentialAccepted(value: unknown, maxBytes: number, bindings?: SensitiveInputBindings): boolean {
  if (literalCredential(value, maxBytes)) return true;
  const bytes = boundCredential(value, maxBytes, bindings);
  bytes?.fill(0);
  return bytes !== null;
}

export function credentialRefused(member: string, name?: unknown): never {
  const key = address(LOCATIONS.body, member);
  throw new RequestCompositionError(typeof name === "string" && isBindingName(name) ? errors.credential_binding_unavailable : errors.credential_refused, [{ key, path: member, code: requestsConfig.violations.codes.credential_refused }], refusal(key));
}

export function resolveCredentials(contract: LoadedOperationContract, values: Record<string, unknown>, bindings?: SensitiveInputBindings, filled: ReadonlySet<string> = new Set()): readonly ResolvedCredential[] {
  const resolved: ResolvedCredential[] = [];
  for (const member of contract.body?.members ?? []) {
    if (!member.credentialInput || filled.has(member.name) || member.credentialInput.mode !== credentialModes.opaque_binding) continue;
    const found = readOwnDataValue(values, address(LOCATIONS.body, member.name));
    if (!found.present && !member.required) continue;
    const name = found.value;
    if (found.present && literalCredential(name, member.credentialInput.maxDecodedBytes)) continue;
    const bytes = boundCredential(name, member.credentialInput.maxDecodedBytes, bindings);
    if (bytes === null) credentialRefused(member.name, name);
    resolved.push({ path: member.name, bytes: Uint8Array.from(bytes), binding: name as string });
  }
  return Object.freeze(resolved);
}
