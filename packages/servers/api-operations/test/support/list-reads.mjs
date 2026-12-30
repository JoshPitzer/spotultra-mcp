import { contractOf, liveOperations, valueSourceOf } from "./generate.mjs";

const plainKey = (records) => records.replace(/^response:/u, "").replace(/\[\]$/u, "");

export function singleParentLists() {
  const found = [];
  for (const id of liveOperations) {
    const contract = contractOf(id);
    const source = valueSourceOf(id);
    const [list, ...others] = source.lists ?? [];
    if (contract.method !== "GET" || list === undefined || others.length > 0) continue;
    const key = plainKey(list.records);
    if (key.includes(".")) continue;
    const parents = source.members.filter((member) => member.kind === "identity" && member.required && member.member.startsWith("path_parameters:"));
    if (parents.length === 1) found.push({ id, contract, list, key, parent: parents[0] });
  }
  return found;
}
