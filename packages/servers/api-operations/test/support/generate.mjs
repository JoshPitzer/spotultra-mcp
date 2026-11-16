import { readCorpusJson } from "./corpus.mjs";

export const guid = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

const index = readCorpusJson("index.json").ids;

export const liveOperations = Object.entries(index).flatMap(([plane, ids]) => Object.entries(ids).filter(([, entry]) => entry.retired === undefined).map(([id]) => `${plane}/${id}`));

const contracts = new Map();
const sources = new Map();

export function contractOf(id) {
  if (!contracts.has(id)) contracts.set(id, readCorpusJson(id, "operation-contract", "operation-contract.json"));
  return contracts.get(id);
}

export function valueSourceOf(id) {
  if (!sources.has(id)) sources.set(id, readCorpusJson(id, "operation-contract", "operation-contract-value-source.json"));
  return sources.get(id);
}

export const enumValues = new Map();

export function enumOf(ref) {
  if (!enumValues.has(ref)) enumValues.set(ref, readCorpusJson("enum", String(ref), "enum.json").values);
  return enumValues.get(ref);
}

export function allLists() {
  return liveOperations.flatMap((id) => (valueSourceOf(id).lists ?? []).map((list) => ({ operation: id, list })));
}

export function shortMember(records, member) {
  return member.startsWith(`${records}.`) ? member.slice(records.length + 1) : member;
}

export function consumersOf(operation, records) {
  const found = [];
  for (const id of liveOperations) {
    for (const member of valueSourceOf(id).members) {
      const source = member.source;
      if (member.kind === "identity" && source?.operation === operation && source.records === records && member.many?.fill !== "named") found.push({ operation: id, member: member.member });
    }
  }
  return found;
}

function place(target, segments, value, decoy) {
  const [head, ...rest] = segments;
  const many = head.endsWith("[]");
  const name = many ? head.slice(0, -2) : head;
  if (rest.length === 0) {
    if (name.length === 0) return many ? [decoy, value] : value;
    target[name] = many ? [decoy, value].filter((entry) => entry !== undefined) : value;
    return target;
  }
  if (many) {
    const element = place({}, rest, value, decoy);
    target[name] = [place({}, rest, decoy, decoy), element];
    return target;
  }
  target[name] = place({}, rest, value, decoy);
  return target;
}

export function recordWith(short, value, decoy) {
  const segments = short.split(".").flatMap((part) => part === "[]" ? ["[]"] : [part]);
  const record = { id: guid(1), displayName: "Generated", name: "Generated" };
  place(record, segments, value, decoy);
  return record;
}

export function conditionCase(condition, records) {
  const short = shortMember(records, condition.member);
  switch (condition.compare) {
    case "value": return { short, where: "Sweep Text", said: "Sweep Text", yes: "sweep text", no: "Sweep Text longer", decoy: "other" };
    case "fixed_values": {
      const values = condition.values ?? enumOf(condition.enum_ref);
      const yes = values[0];
      const no = values.find((value) => value !== yes);
      return { short, where: yes, said: String(yes), yes, no: no ?? null, decoy: no ?? null };
    }
    case "identity": return { short, where: guid(77), said: guid(77), yes: guid(77), no: guid(78), decoy: guid(79) };
    case "date": return { short, where: { before: "2026-01-01" }, said: "before 2026", yes: "2025-06-01T10:00:00Z", no: "2026-06-01T10:00:00Z", decoy: "2027-01-01T00:00:00Z" };
    case "number": return { short, where: { above: 10 }, said: "above 10", yes: 50, no: 5, decoy: 1 };
    default: return undefined;
  }
}

export function sample(descriptor, name = "value", depth = 0) {
  if (descriptor.fixedValue !== undefined) return descriptor.fixedValue;
  if (descriptor.permitted_values?.length) return descriptor.permitted_values[0];
  switch (descriptor.type) {
    case "boolean": return true;
    case "integer": case "number": return Math.max(descriptor.minimum ?? 1, 1);
    case "array": return Array.from({ length: Math.max(descriptor.min_items ?? 1, 1) }, () => descriptor.items === undefined ? "sweep" : sample(descriptor.items, name, depth + 1));
    case "object": case "dynamic_object": {
      const output = {};
      for (const member of descriptor.members ?? []) if (member.required && depth < 6) setDotted(output, member.name, sample(member, member.name, depth + 1));
      return output;
    }
    case "binary": return "c3dlZXA=";
    default: return text(descriptor, name);
  }
}

function text(descriptor, name) {
  const length = (value) => value.padEnd(descriptor.min_length ?? 0, "x").slice(0, descriptor.max_length ?? 200);
  switch (descriptor.format) {
    case "uuid": return guid(5);
    case "date": return "2026-01-15";
    case "date-time": return "2026-01-15T10:00:00Z";
    case "date-time-rfc7231": return "Thu, 15 Jan 2026 10:00:00 GMT";
    case "uri": return "https://example.com/sweep";
    case "byte": return "c3dlZXA=";
    case "email": return "sweep@example.com";
    default: return length(`sweep ${name}`.replace(/[^A-Za-z0-9 ]/gu, ""));
  }
}

export function setDotted(target, dotted, value) {
  const parts = dotted.split(".");
  let current = target;
  for (const part of parts.slice(0, -1)) current = current[part] ??= {};
  current[parts.at(-1)] = value;
}
