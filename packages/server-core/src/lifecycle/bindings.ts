import type { LoadedOperationContract, RequestMember, ResponseLifecycle, SlotBinding } from "../contracts/index.js";
import { pattern } from "../shared/pattern.js";
import { address, LOCATION_BINDING_PREFIX, LOCATIONS, RESPONSE_HEADER_PREFIX, RESPONSE_PREFIX } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { lifecycleConfig } from "./config.js";
import type { LifecycleLimits, LifecycleRequest, LifecycleResponse, LinkedComposer, LinkedOperation } from "./types.js";
import { trackingUrl } from "./urls.js";
import { header } from "./headers.js";
import { LifecycleError } from "./errors.js";
import { sameJson } from "../shared/json.js";
import { lifecycleKinds } from "./support.js";
import { own, readPath } from "./paths.js";

const { errors, patterns } = lifecycleConfig;
const integerText = pattern(shared.patterns.decimal_integer);
const numberText = pattern(patterns.number_text);
const templateVariable = pattern(patterns.path_template_variable);
const controlCharacters = pattern(shared.patterns.control_characters);
const memberTypes = shared.contract.member_types;

export function returned(response: LifecycleResponse | undefined, from: string): { readonly present: boolean; readonly value?: unknown } {
  if (response === undefined) return { present: false };
  if (from.startsWith(RESPONSE_HEADER_PREFIX)) {
    const value = header(response, from.slice(RESPONSE_HEADER_PREFIX.length));
    return value === undefined ? { present: false } : { present: true, value };
  }
  return readPath(response.body, from);
}

function handle(response: LifecycleResponse | undefined, from: string): unknown {
  const value = returned(response, from);
  if (!value.present || value.value === null || value.value === "") throw new LifecycleError(errors.accepted_handle_missing);
  return value.value;
}

const readMethod = (method: string): boolean => shared.http.read_methods.includes(method);

const fromResponse = (from: string): boolean => from.startsWith(RESPONSE_PREFIX) || from.startsWith(RESPONSE_HEADER_PREFIX);

export function linkedValues(values: Readonly<Record<string, unknown>>, bindings: readonly SlotBinding[], response?: LifecycleResponse): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const binding of bindings) {
    if (fromResponse(binding.from)) {
      result[binding.to] = handle(response, binding.from);
      continue;
    }
    const source = own(values, binding.from);
    if (!source.present || Object.hasOwn(result, binding.to)) throw new LifecycleError(errors.invalid_linked_binding);
    result[binding.to] = source.value;
  }
  return result;
}

export function followsItself(contract: LoadedOperationContract, lifecycle: ResponseLifecycle): boolean {
  return lifecycle.kind === lifecycleKinds.accepted_with_reconciliation_read && lifecycle.reads === undefined && lifecycle.read.plane === contract.plane && lifecycle.read.spotultraId === contract.spotultraId;
}

export function requireLinkedRead(contract: LoadedOperationContract): void {
  if (!readMethod(contract.method) || contract.concurrency != null || contract.responseVariants.some((variant) => variant.lifecycle.kind !== lifecycleKinds.terminal && !followsItself(contract, variant.lifecycle))) throw new LifecycleError(errors.invalid_linked_read_contract);
}

function scalar(value: string, member: RequestMember): unknown {
  if (member.type === memberTypes.string) return value;
  if (member.type === memberTypes.boolean) {
    if (value === shared.text.true_text) return true;
    if (value === shared.text.false_text) return false;
  }
  if (member.type === memberTypes.integer && integerText.test(value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number)) return number;
  }
  if (member.type === memberTypes.number && numberText.test(value)) {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  throw new LifecycleError(errors.invalid_location_scalar);
}

export interface LocatedRead {
  readonly request: LifecycleRequest;
  readonly located: Readonly<Record<string, unknown>>;
}

export async function composeBound(operation: LinkedOperation, values: Readonly<Record<string, unknown>>, bindings: readonly SlotBinding[], compose: LinkedComposer, response: LifecycleResponse): Promise<LocatedRead | null> {
  try {
    const located = linkedValues(values, bindings, response);
    return { request: await compose(operation, located), located };
  } catch { return null; }
}

export async function composeLocation(operation: LinkedOperation, location: string, values: Readonly<Record<string, unknown>>, bindings: readonly SlotBinding[], limits: LifecycleLimits, compose: LinkedComposer, accepted: { readonly response: LifecycleResponse; readonly contracted: boolean }): Promise<LocatedRead | null> {
  requireLinkedRead(operation.contract);
  if (operation.contract.unsupportedCredentialInputs?.length || operation.contract.conditionalCredentialInputPaths?.length) throw new LifecycleError(errors.credential_linked_read_unsupported);
  try {
    const origin = new URL(shared.http.origin_prefix + operation.contract.host).origin;
    const parsed = trackingUrl(location, limits, origin);
    if (parsed.origin !== origin && !(accepted.contracted === true && operation.locationHosts.some((host) => host.test(parsed.hostname)))) return null;
    const template = operation.contract.path.split(shared.paths.separator);
    const parts = parsed.pathname.split(shared.paths.separator);
    if (template.length !== parts.length) return null;
    const targetValues: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    const pathMembers = new Map(operation.contract.pathParameters?.members.map((member) => [member.name, member]) ?? []);
    const queryMembers = new Map(operation.contract.queryParameters?.members.map((member) => [member.name, member]) ?? []);
    for (const [index, segment] of template.entries()) {
      const decoded = decodeURIComponent(parts[index]!);
      const variable = templateVariable.exec(segment);
      if (variable === null) {
        if (decoded !== decodeURIComponent(segment)) return null;
      } else {
        const member = pathMembers.get(variable[1]!);
        if (member === undefined) return null;
        targetValues[address(LOCATIONS.path, member.name)] = scalar(decoded, member);
      }
    }
    const seen = new Set<string>();
    for (const [name, value] of parsed.searchParams) {
      if (seen.has(name) || controlCharacters.test(name + value)) return null;
      const member = queryMembers.get(name);
      if (member === undefined) return null;
      targetValues[address(LOCATIONS.query, name)] = scalar(value, member);
      seen.add(name);
    }
    for (const binding of bindings) {
      if (binding.from.startsWith(LOCATION_BINDING_PREFIX)) {
        if (binding.from.slice(LOCATION_BINDING_PREFIX.length) !== binding.to || !Object.hasOwn(targetValues, binding.to)) return null;
        continue;
      }
      const source = fromResponse(binding.from) ? returned(accepted.response, binding.from) : own(values, binding.from);
      if (!source.present) return null;
      const extracted = own(targetValues, binding.to);
      if (extracted.present && !sameJson(extracted.value, source.value)) return null;
      targetValues[binding.to] = source.value;
    }
    const request = await compose(operation, targetValues);
    if (request.method !== shared.http.methods.get) return null;
    const composedUrl = trackingUrl(request.url, limits);
    if (composedUrl.origin !== origin || composedUrl.pathname !== parsed.pathname) return null;
    for (const [name, value] of parsed.searchParams) if (composedUrl.searchParams.get(name) !== value) return null;
    return { request, located: targetValues };
  } catch { return null; }
}
