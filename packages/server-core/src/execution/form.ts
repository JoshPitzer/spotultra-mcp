import { shared } from "../shared/config.js";
import { LOCATION_SEPARATOR, LOCATIONS, MEMBER_SEPARATOR } from "../shared/addresses.js";
import { sourcesConfig } from "../sources/config.js";
import { executionConfig } from "./config.js";
import { resolveRequestSlots, secretInputs, secretInputsNotice, type RequestWirePolicy, type ResolvedDescriptor } from "../requests/index.js";
import type { OperationExecutorInput } from "../ports/index.js";
import type { ResolvedOperation } from "./resolve.js";
import { downloadDeclarations } from "./download-policy.js";
import { object, OperationExecutorError } from "./errors.js";

const sections = Object.entries(sourcesConfig.addresses.request_sections);
const directory = executionConfig.value_directory;

function directoryMember(key: string): string {
  const at = key.indexOf(LOCATION_SEPARATOR);
  const section = sections.find(([, location]) => location === key.slice(0, at))?.[0] ?? key.slice(0, at);
  return section + sourcesConfig.addresses.separator + key.slice(at + LOCATION_SEPARATOR.length);
}

function directoryInstructions(members: readonly unknown[]): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const record of members) {
    const member = object(record) ? record[directory.entry.member] : undefined;
    const instruction = object(record) ? record[directory.entry.instruction] : undefined;
    if (typeof member === "string" && typeof instruction === "string") found.set(member, instruction);
  }
  return found;
}

function holdsCredential(descriptor: ResolvedDescriptor | undefined): boolean {
  if (descriptor === undefined) return false;
  return descriptor.credential_input !== undefined || holdsCredential(descriptor.items) || (descriptor.members ?? []).some(holdsCredential);
}

function enclosing(location: string, name: string): string | undefined {
  const at = name.lastIndexOf(MEMBER_SEPARATOR);
  return at < 1 ? undefined : location + LOCATION_SEPARATOR + name.slice(0, at);
}

export async function operationForm(input: OperationExecutorInput, operation: ResolvedOperation): Promise<Readonly<Record<string, unknown>>> {
  const path = [operation.entry.id, shared.corpus.documents.value_directory].join(shared.paths.separator);
  const instructions: unknown = JSON.parse(await input.catalog.readText(path, input.limits.value_directory_max_bytes));
  const members = object(instructions) ? instructions[directory.members] : undefined;
  if (!object(instructions) || instructions[directory.plane] !== operation.entry.plane || instructions[directory.spotultra_id] !== operation.entry.reference_id || !Array.isArray(members)) throw new OperationExecutorError(executionConfig.codes.value_directory_invalid);
  const fixed = operation.entry.fixed_query ?? {};
  const said = directoryInstructions(members);
  const resolved = resolveRequestSlots(operation.contract, operation.enums, operation.contract.sourceDocument, operation.entry.wire_policy as RequestWirePolicy | undefined);
  const credentialObjects = new Set(resolved.flatMap((slot) => slot.descriptor.credential_input === undefined ? [] : [enclosing(slot.location, slot.name)].filter((key): key is string => key !== undefined)));
  const slots = resolved.map((slot) => {
    const fixedValue = slot.location === LOCATIONS.query && Object.hasOwn(fixed, slot.name) ? fixed[slot.name] : undefined;
    const whenSent = slot.location === LOCATIONS.body && slot.required && operation.contract.body?.required !== true;
    const instruction = slot.descriptor.credential_input === undefined ? undefined : said.get(directoryMember(slot.key));
    const scope = enclosing(slot.location, slot.name);
    const nested = slot.descriptor.credential_input === undefined && holdsCredential(slot.descriptor);
    const sibling = slot.descriptor.credential_input === undefined && (nested || scope !== undefined && credentialObjects.has(scope)) ? said.get(directoryMember(slot.key)) : undefined;
    const described = instruction !== undefined ? { ...slot, descriptor: { ...slot.descriptor, credential_input: { ...slot.descriptor.credential_input!, instruction } } } : sibling !== undefined ? { ...slot, instruction: sibling } : slot;
    const shown = whenSent ? { ...described, required: false, required_when_body_sent: true } : described;
    return fixedValue === undefined ? shown : { ...shown, server_owned: true, descriptor: { ...slot.descriptor, fixedValue } };
  });
  return {
    plane: operation.entry.provider, id: operation.entry.reference_id, operation: operation.contract.operation,
    operation_sha256: operation.entry.contract_sha256, method: operation.contract.method, effect: operation.entry.effect,
    execution_identity: operation.contract.executionIdentity, ...secretInputsNotice(secretInputs(operation.contract)), slots,
    required_wrappers: (operation.contract.requiredWrappers ?? []).map((wrapper) => ({ path: wrapper.path, when: wrapper.when })),
    ...(operation.contract.memberGroups === undefined ? {} : { member_groups: operation.contract.memberGroups.map((group) => ({ members: group.members, choose: group.choose, says: executionConfig.form.member_groups.says[group.choose] })) }),
    selectable_response_paths: operation.contract.selectablePaths,
    response_variants: operation.contract.responseVariants.map((variant) => ({ status: variant.status, lifecycle: variant.lifecycle, selectable_paths: variant.selectablePaths, headers: variant.headers ?? [] })),
    file_downloads: downloadDeclarations(operation), instructions: members,
    ...(operation.entry.wire_policy ? { wire_policy: operation.entry.wire_policy } : {}),
    response_limits: input.limits.projection,
  };
}
