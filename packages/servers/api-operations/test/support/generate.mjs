import { readCorpusJson } from "./corpus.mjs";
import { requestAddress } from "@spotultra/server-core";
import { guid, sample, shortMember } from "./builders.mjs";

export { guid, recordWith, sample, setDotted, shortMember } from "./builders.mjs";

const index = readCorpusJson("index.json").ids;

export const liveOperations = Object.entries(index).flatMap(([plane, ids]) => Object.entries(ids).filter(([, entry]) => entry.retired === undefined).map(([id]) => `${plane}/${id}`));

const contracts = new Map();
const sources = new Map();

export function contractOf(id) {
  if (!contracts.has(id)) contracts.set(id, readCorpusJson(id, "operation-contract", "operation-contract.json"));
  return contracts.get(id);
}

export function trackingOperation(role) {
  const matches = liveOperations.filter((id) => {
    const tracking = contractOf(id).lifecycle_tracking;
    return tracking?.kind === "fabric_core_lro" && tracking.role === role;
  });
  if (matches.length !== 1) throw new Error(`Expected one Fabric ${role} read, found ${matches.length}`);
  return matches[0];
}

export function valueSourceOf(id) {
  if (!sources.has(id)) sources.set(id, readCorpusJson(id, "operation-contract", "operation-contract-value-source.json"));
  return sources.get(id);
}

const refused = new Map();

function refusedBy(id) {
  if (!refused.has(id)) {
    const values = new Map();
    for (const rule of valueSourceOf(id).service_refusals ?? []) {
      const at = requestAddress(rule.member);
      if (at !== undefined) values.set(`${at.location}:${at.path}`, rule.values);
    }
    refused.set(id, values);
  }
  return refused.get(id);
}

export function sampleFor(id, slot) {
  const value = sample(slot.descriptor, slot.name);
  const taken = refusedBy(id).get(slot.key) ?? [];
  return taken.includes(value) ? slot.descriptor.permitted_values?.find((permitted) => !taken.includes(permitted)) ?? value : value;
}

export const enumValues = new Map();

export function enumOf(ref) {
  if (!enumValues.has(ref)) enumValues.set(ref, readCorpusJson("enum", String(ref), "enum.json").values);
  return enumValues.get(ref);
}

export function allLists() {
  return liveOperations.flatMap((id) => (valueSourceOf(id).lists ?? []).map((list) => ({ operation: id, list })));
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

export function conditionCase(condition, records) {
  const short = shortMember(records, condition.member);
  switch (condition.compare) {
    case "value": return { short, where: "Sweep Text", yes: "sweep text", no: "Sweep Text longer", decoy: "other" };
    case "fixed_values": {
      const values = condition.values ?? enumOf(condition.enum_ref);
      const yes = values[0];
      const no = values.find((value) => value !== yes);
      return { short, where: yes, yes, no: no ?? null, decoy: no ?? null };
    }
    case "identity": return { short, where: guid(77), yes: guid(77), no: guid(78), decoy: guid(79) };
    case "date": return { short, where: { before: "2026-01-01" }, yes: "2025-06-01T10:00:00Z", no: "2026-06-01T10:00:00Z", decoy: "2027-01-01T00:00:00Z" };
    case "number": return { short, where: { above: 10 }, yes: 50, no: 5, decoy: 1 };
    default: return undefined;
  }
}
