import { contractsConfig } from "../contracts/config.js";
import type { JsonScalar, LoadedOperationContract, RequestDescriptor, RequestMember } from "../contracts/index.js";
import { ADDRESS_ROOT, BODY_ROOT, LOCATIONS, address } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { requestsConfig } from "./config.js";
import { RequestCompositionError, type RequestEnum, type RequestSlot, type ResolvedDescriptor, type ResolvedMember } from "./types.js";

const { credential_modes: credentialModes, ownership, sensitivity } = contractsConfig.grammar;
const memberTypes = shared.contract.member_types;

export function safeInput(descriptor: RequestDescriptor): boolean {
  if ((descriptor as RequestMember).credentialInput !== undefined) return true;
  if (descriptor.sensitivity?.when === sensitivity.when.always) return false;
  if (descriptor.type === memberTypes.array && descriptor.items !== undefined) return safeInput(descriptor.items);
  if (descriptor.type === memberTypes.object && descriptor.members?.length) return descriptor.members.some(safeInput);
  return true;
}

function credentialInput(member: RequestMember): Pick<ResolvedDescriptor, "credential_input"> {
  if (member.credentialInput === undefined) return {};
  const { mode, maxDecodedBytes, sqlToken } = member.credentialInput;
  return { credential_input: {
    mode, max_decoded_bytes: maxDecodedBytes,
    ...(mode === credentialModes.opaque_binding ? { accepts: requestsConfig.credentials.accepts } : {}),
    ...(sqlToken === undefined ? {} : { sql_token: { marker: requestsConfig.sql_token.marker, says: requestsConfig.sql_token.says, ...(sqlToken.sets.length === 0 ? {} : { sets: sqlToken.sets.map((set) => ({ ...set })) }), ...(sqlToken.absent.length === 0 ? {} : { absent: [...sqlToken.absent] }), ...(sqlToken.present.length === 0 ? {} : { present: [...sqlToken.present] }) } }),
  } };
}

function descriptor(source: RequestDescriptor, enums: ReadonlyMap<number, RequestEnum>): ResolvedDescriptor {
  const { enum_ref: enumRef, items, members, ...properties } = source;
  const resolved: ResolvedDescriptor = {
    ...properties,
    ...(items === undefined ? {} : { items: descriptor(items, enums) }),
    ...(members === undefined ? {} : { members: members.filter(safeInput).map((member): ResolvedMember => ({
      ...descriptor(member, enums), name: member.name, required: member.required,
      ...(member.recursive === true ? { recursive: true } : {}),
      ...credentialInput(member),
    })) }),
  };
  if (enumRef === undefined) return resolved;
  const entry = enums.get(enumRef);
  if (!entry || entry.type !== source.type) throw new RequestCompositionError(requestsConfig.errors.enum_unavailable);
  return { ...resolved, permitted_values: entry.choices.values, ...(entry.choices.deprecated_values === undefined ? {} : { deprecated_values: entry.choices.deprecated_values }), values_closed: entry.closed };
}

export function resolveRequestSlots(contract: LoadedOperationContract, enums: ReadonlyMap<number, RequestEnum>, fixedQuery?: Readonly<Record<string, JsonScalar>>): readonly RequestSlot[] {
  const slots: RequestSlot[] = [];
  function add(location: string, members: readonly RequestMember[] | undefined): void {
    for (const member of members ?? []) {
      if (!safeInput(member)) continue;
      slots.push({
        key: address(location, member.name), location: location as RequestSlot["location"], name: member.name, required: member.required,
        descriptor: {
          ...descriptor(member, enums),
          ...(location === LOCATIONS.header && contract.transport?.metadata_header === member.name ? { metadata_header: true as const } : {}),
          ...credentialInput(member),
        },
        ...(member.fixedValue === undefined ? {} : { server_owned: true }),
      });
    }
  }
  add(LOCATIONS.host, contract.hostParameters?.members);
  add(LOCATIONS.path, contract.pathParameters?.members);
  add(LOCATIONS.query, contract.queryParameters?.members);
  add(LOCATIONS.header, contract.headerParameters?.members);
  if (contract.body) {
    if (contract.body.root.type === memberTypes.object) add(LOCATIONS.body, contract.body.members);
    else if (safeInput(contract.body.root)) {
      const inline = contract.body.inlineBinary;
      const multipart = contract.body.inlineMultipartFile;
      const transport = inline ? { input_encoding: inline.inputEncoding, content_type: inline.contentType, ...(inline.maxDecodedBytes === undefined ? {} : { max_decoded_bytes: inline.maxDecodedBytes }) }
        : multipart ? { input_transport: requestsConfig.binary.multipart_input_transport, part_name: multipart.partName, input_encoding: multipart.inputEncoding, content_type: multipart.contentType, ...(multipart.maxDecodedBytes === undefined ? {} : { max_decoded_bytes: multipart.maxDecodedBytes }), filename_policy: { allowed_exact_names: multipart.filenamePolicy.allowedExactNames, allowed_suffixes: multipart.filenamePolicy.allowedSuffixes } }
        : {};
      slots.push({ key: BODY_ROOT, location: LOCATIONS.body as RequestSlot["location"], name: ADDRESS_ROOT, required: contract.body.required, descriptor: { ...descriptor(contract.body.root, enums), ...transport } });
    }
  }
  const derived = new Set((contract.requestDiscriminators ?? []).filter((entry) => entry.ownership === ownership.derived).map((entry) => address(LOCATIONS.body, entry.path)));
  const controlled = new Set<string>();
  for (const variant of contract.responseVariants ?? []) {
    if (variant.pagination?.tokenQueryParameter) controlled.add(address(LOCATIONS.query, variant.pagination.tokenQueryParameter));
    if (variant.pagination?.tokenBodyMember) controlled.add(address(LOCATIONS.body, variant.pagination.tokenBodyMember));
  }
  const fixed = new Map(Object.entries(fixedQuery ?? {}).map(([name, value]) => [address(LOCATIONS.query, name), value]));
  for (const [key, value] of fixed) {
    const slot = slots.find((candidate) => candidate.key === key);
    if (!slot || slot.descriptor.fixedValue !== undefined && slot.descriptor.fixedValue !== value) throw new RequestCompositionError(requestsConfig.errors.fixed_query_invalid);
  }
  const result = slots.map((slot) => {
    const fixedValue = fixed.get(slot.key);
    if (fixedValue !== undefined) return { ...slot, server_owned: true, descriptor: { ...slot.descriptor, fixedValue } };
    return derived.has(slot.key) || controlled.has(slot.key) ? { ...slot, server_owned: true } : slot;
  });
  return Object.freeze(result);
}
