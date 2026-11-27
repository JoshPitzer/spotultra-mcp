import type { LoadedOperationContract, RequestMember, SlotBinding } from "../contracts/index.js";
import { pattern } from "../shared/pattern.js";
import { address, LOCATION_BINDING_PREFIX, LOCATIONS, RESPONSE_PREFIX } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { lifecycleConfig } from "./config.js";
import type { LifecycleLimits, LifecycleRequest, LinkedComposer, LinkedOperation } from "./types.js";
import { cleanHttps, LifecycleError, lifecycleKinds, own, readPath, sameJson } from "./support.js";

const { errors, patterns } = lifecycleConfig;
const integerText = pattern(shared.patterns.decimal_integer);
const numberText = pattern(patterns.number_text);
const templateVariable = pattern(patterns.path_template_variable);
const controlCharacters = pattern(shared.patterns.control_characters);
const memberTypes = shared.contract.member_types;

export function linkedValues(values: Readonly<Record<string, unknown>>, bindings: readonly SlotBinding[], response?: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const binding of bindings) {
    if (binding.from.startsWith(LOCATION_BINDING_PREFIX)) throw new LifecycleError(errors.location_binding_requires_response);
    if (binding.from.startsWith(RESPONSE_PREFIX)) {
      const returned = response === undefined ? { present: false } : readPath(response, binding.from);
      if (!returned.present || returned.value === null || returned.value === "") throw new LifecycleError(errors.accepted_handle_missing);
      result[binding.to] = returned.value;
      continue;
    }
    const source = own(values, binding.from);
    if (!source.present || Object.hasOwn(result, binding.to)) throw new LifecycleError(errors.invalid_linked_binding);
    result[binding.to] = source.value;
  }
  return result;
}

export function requireLinkedRead(contract: LoadedOperationContract): void {
  if (contract.method !== shared.http.methods.get || contract.concurrency != null || contract.responseVariants.some((variant) => variant.lifecycle.kind !== lifecycleKinds.terminal)) throw new LifecycleError(errors.invalid_linked_read_contract);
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

export async function composeLocation(operation: LinkedOperation, location: string, values: Readonly<Record<string, unknown>>, bindings: readonly SlotBinding[], limits: LifecycleLimits, compose: LinkedComposer): Promise<LifecycleRequest | null> {
  requireLinkedRead(operation.contract);
  if (operation.contract.unsupportedCredentialInputs?.length || operation.contract.conditionalCredentialInputPaths?.length) throw new LifecycleError(errors.credential_linked_read_unsupported);
  try {
    const origin = new URL(shared.http.origin_prefix + operation.contract.host).origin;
    const parsed = cleanHttps(location, limits.max_continuation_uri_bytes, origin);
    if (parsed.origin !== origin) return null;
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
      const source = own(values, binding.from);
      if (!source.present) return null;
      const extracted = own(targetValues, binding.to);
      if (extracted.present && !sameJson(extracted.value, source.value)) return null;
      targetValues[binding.to] = source.value;
    }
    const request = await compose(operation, targetValues);
    if (request.method !== shared.http.methods.get) return null;
    const composedUrl = cleanHttps(request.url, limits.max_continuation_uri_bytes);
    if (composedUrl.origin !== parsed.origin || composedUrl.pathname !== parsed.pathname) return null;
    for (const [name, value] of parsed.searchParams) if (composedUrl.searchParams.get(name) !== value) return null;
    return request;
  } catch { return null; }
}
