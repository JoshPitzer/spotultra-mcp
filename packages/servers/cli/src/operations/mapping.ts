import { pattern, shared } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import { operationsConfig } from "./config.js";

const { capabilities, schema } = operationsConfig;
const roleLine = pattern(schema.role);
const operationId = pattern(schema.operation);
const slotLine = pattern(schema.slot);

interface Mapping {
  readonly workspace: string;
  readonly personal?: string;
  readonly slots?: Readonly<Record<string, string>>;
}

function invalid(): never {
  refuse(errors.bindings_invalid);
}

function readId(line: string | undefined, prefix: string, seen: Set<string>): string {
  if (!line?.startsWith(prefix)) invalid();
  const id = line.slice(prefix.length);
  if (!operationId.test(id)) invalid();
  if (seen.has(id)) refuse(errors.operation_mismatch, id);
  seen.add(id);
  return id;
}

function readSlots(next: () => string | undefined, inputs: readonly string[]): Mapping["slots"] {
  if (!inputs.length) return undefined;
  if (next() !== schema.slots) invalid();
  const slots: Record<string, string> = {};
  const targets = new Set<string>();
  for (let i = 0; i < inputs.length; i += 1) {
    const fields = slotLine.exec(next() ?? "")?.groups;
    if (!fields) invalid();
    const { input, target, member } = fields;
    if (!input || !target || !member || !inputs.includes(input) || Object.hasOwn(slots, input) || targets.has(target) ||
        member.split(shared.addresses.member_separator).some(part => !part || shared.addresses.reserved_member_names.includes(part))) invalid();
    targets.add(target);
    slots[input] = target;
  }
  return slots;
}

export function parseBindings(text: string): Record<keyof typeof capabilities, Mapping> {
  if (typeof text !== "string") invalid();
  const lines = text.split(schema.line_break);
  if (lines.at(-1) === "") lines.pop();
  let position = 0;
  const next = () => lines[position++];
  const ids = new Set<string>();
  const rows: Record<string, Mapping> = {};
  while (position < lines.length) {
    const role = roleLine.exec(next() ?? "")?.[1];
    if (!role || !Object.hasOwn(capabilities, role) || Object.hasOwn(rows, role)) invalid();
    const spec = capabilities[role as keyof typeof capabilities];
    const workspace = readId(next(), schema.workspace, ids);
    const personal = "personal" in spec && spec.personal ? readId(next(), schema.personal, ids) : undefined;
    const slots = readSlots(next, spec.inputs);
    if (personal && (!slots || !Object.hasOwn(slots, operationsConfig.arguments.workspace))) invalid();
    rows[role] = { workspace, ...(personal ? { personal } : {}), ...(slots ? { slots } : {}) };
    if (lines[position] === "") {
      while (lines[position] === "") position += 1;
      if (position === lines.length) invalid();
    }
  }
  if (Object.keys(rows).length !== Object.keys(capabilities).length) invalid();
  return rows as Record<keyof typeof capabilities, Mapping>;
}
