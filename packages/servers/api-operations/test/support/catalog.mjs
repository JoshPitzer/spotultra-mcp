import { readFileSync } from "node:fs";
import { operationHandlers } from "../../dist/src/server/operations.js";

const limits = JSON.parse(readFileSync(new URL("../../config/planning/limits.json", import.meta.url), "utf8"));

export const isChild = (row) => row.compare === "child_list";

export function resolveValues(rows, valueSets = {}) {
  return rows.map((row) => {
    const { values_in: id, ...rest } = row;
    const resolved = id === undefined ? { ...rest } : { ...rest, ...valueSets[id] };
    return Array.isArray(resolved.conditions) ? { ...resolved, conditions: resolveValues(resolved.conditions, valueSets) } : resolved;
  });
}

export function childMembers(list) {
  return list.conditions.filter(isChild).map((row) => row.member);
}

export async function* expandedChunks(api, request, key, members) {
  for (let start = 0; start < members.length; start += limits.max_expand) {
    const chunk = members.slice(start, start + limits.max_expand);
    yield { chunk, view: await operationHandlers.operation_plan(api, { ...request, expand: chunk.map((child) => ({ list: key, child })) }) };
  }
}

export async function expandedList(api, request, key, members) {
  const rows = new Map();
  for await (const { chunk, view } of expandedChunks(api, request, key, members)) {
    for (const row of resolveValues(view.lists[key].conditions, view.value_sets)) if (chunk.includes(row.member)) rows.set(row.member, row);
  }
  return rows;
}

export async function fullList(api, request, view, key) {
  const list = view.lists[key];
  const expanded = await expandedList(api, request, key, childMembers(list));
  return { ...list, conditions: resolveValues(list.conditions, view.value_sets).map((row) => expanded.get(row.member) ?? row) };
}
