import type { LoadedOperationContract, RequestDescriptor, RequestMember } from "../contracts/index.js";
import { requestDescriptorAt } from "../contracts/index.js";
import { fieldTree } from "../shared/field-tree.js";
import { type JsonObject, type JsonValue } from "../shared/json.js";
import { requestsConfig } from "./config.js";
import { fixedValueRefusal } from "./fixed-values.js";
import { RequestCompositionError, type CollectedViolation, type RequestViolation, type ResolvedDescriptor } from "./types.js";

const { codes, reply } = requestsConfig.violations;
const typed: readonly string[] = [codes.wrong_type, codes.missing_required];

type Described = ResolvedDescriptor | RequestDescriptor;

function expected(descriptor: Described, code: string, bound: string | undefined): JsonValue | undefined {
  if (typed.includes(code)) return descriptor.type;
  if (code === codes.value_not_permitted) return (descriptor as ResolvedDescriptor).permitted_values as readonly JsonValue[] as JsonValue[] | undefined;
  if (code === codes.constraint_violated && bound !== undefined) return (descriptor as unknown as Readonly<Record<string, JsonValue | undefined>>)[bound];
  return undefined;
}

function guarded(descriptor: Described): boolean {
  return descriptor.sensitivity !== undefined || (descriptor as ResolvedDescriptor).credential_input !== undefined || (descriptor as RequestMember).credentialInput !== undefined;
}

export function violationOf(descriptor: Described, key: string, path: string, code: string, bound?: string): CollectedViolation {
  const takes = expected(descriptor, code, bound);
  return { key, path, code, ...(bound === undefined ? {} : { bound }), ...(takes === undefined ? {} : { expected: takes }), ...(guarded(descriptor) ? { guarded: true as const } : {}) };
}

export function bodyViolation(contract: LoadedOperationContract, key: string, path: string, code: string): CollectedViolation {
  const descriptor = requestDescriptorAt(contract.body?.members ?? [], path);
  return descriptor === null ? { key, path, code } : violationOf(descriptor, key, path, code);
}

export function unknownMember(key: string, path: string, taken: readonly string[]): CollectedViolation {
  return { key, path, code: codes.unknown_member, ...(taken.length === 0 ? {} : { expected: [...taken] }) };
}

export function fixedViolation(key: string, path: string, fixed: JsonValue, given: unknown): CollectedViolation | undefined {
  const says = fixedValueRefusal(fixed, given);
  return says === undefined ? undefined : { key, path, code: codes.fixed_value, says };
}

function settled(violations: readonly CollectedViolation[]): readonly CollectedViolation[] {
  const entries = new Map<string, CollectedViolation>();
  for (const entry of violations) {
    const id = JSON.stringify([entry.key, entry.path, entry.code, entry.bound, entry.limit]);
    entries.set(id, { ...entries.get(id), ...entry });
  }
  return [...entries].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))).map(([, value]) => value);
}

export function composeRefused(violations: readonly CollectedViolation[]): RequestCompositionError {
  const lists = new Map<string, { readonly id: number; readonly entries: JsonValue }>();
  const listed = (entries: JsonValue): number => {
    const text = JSON.stringify(entries);
    const known = lists.get(text) ?? { id: lists.size + 1, entries };
    lists.set(text, known);
    return known.id;
  };
  const shown = settled(violations).map(({ expected: takes, guarded: withheld, says, ...stated }): RequestViolation => {
    const violation = says === undefined ? stated : { ...stated, [reply.says]: says };
    if (takes === undefined || withheld) return violation;
    if (!Array.isArray(takes)) return { ...violation, [reply.expected]: takes };
    return { ...violation, [reply.expected_list]: listed(violation.code === codes.unknown_member ? fieldTree(takes as string[]) : takes) };
  });
  const details: JsonObject = lists.size === 0 ? {} : { [reply.expected_lists]: Object.fromEntries([...lists.values()].map(({ id, entries }) => [String(id), entries])) };
  const unavailable = violations.some((entry) => entry.code === codes.spooled_unavailable) ? requestsConfig.spooled.unavailable : undefined;
  return new RequestCompositionError(requestsConfig.errors.compose_refused, shown, unavailable, lists.size === 0 ? undefined : details);
}
