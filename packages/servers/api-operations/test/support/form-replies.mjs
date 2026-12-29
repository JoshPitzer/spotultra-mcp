import { readFileSync } from "node:fs";
import { KEYS, requestAddress, shared, sourcesConfig } from "@spotultra/server-core";

export const settings = JSON.parse(readFileSync(new URL("../../config/server/form.json", import.meta.url), "utf8"));
const names = settings.form;
const sources = settings.value_sources;
const keyed = { [KEYS.paging]: sources.pagings, [KEYS.context]: sources.contexts, [KEYS.meanings]: sources.meaning_lists, [KEYS.reason]: sources.reasons };
const tables = new Set([sources.source_operations, ...Object.values(keyed)]);

function rowsOf(table, key) {
  if (table === undefined || Array.isArray(table)) return table ?? [];
  const { columns, rows, ...keyed } = table;
  return rows.map((row) => {
    const entry = Object.fromEntries(columns.map((column, index) => [column, row[index]]).filter(([, value]) => value !== null));
    for (const [field, values] of Object.entries(keyed)) if (Object.hasOwn(values, String(entry[key]))) entry[field] = values[String(entry[key])];
    return entry;
  });
}

function requiredOf(slot) {
  return slot.required === true || slot.required_when_body_sent === true;
}

export function slotsOf(form) {
  return rowsOf(form[names.slots], names.key).map(({ descriptor, ...slot }) => {
    const at = slot.key.indexOf(":");
    const location = slot.location ?? slot.key.slice(0, at);
    const name = slot.name ?? slot.key.slice(at + 1);
    return { ...slot, location, name, descriptor: name === shared.addresses.root ? descriptor : { name, required: requiredOf(slot), ...descriptor } };
  });
}

export function variantsOf(form) {
  return rowsOf(form[names.response_variants], names.status).map((variant) => ({ selectable_paths: [], headers: [], ...variant }));
}

function selectablePathsOf(form) {
  return form[names.selectable_response_paths] ?? [...new Set(variantsOf(form).flatMap((variant) => variant.selectable_paths))];
}

function valueSourcesOf(form) {
  const view = form[names.value_sources];
  if (view?.status !== sourcesConfig.statuses.available || Array.isArray(view.members)) return view;
  const slots = new Map(slotsOf(form).map((slot) => [slot.key, slot]));
  const separate = (value) => {
    const { [KEYS.operations]: operations, ...facts } = value ?? {};
    return Array.isArray(operations) ? operations.map((operation) => ({ [KEYS.operation]: operation, ...facts })) : [value];
  };
  const resolved = (value) => {
    if (Array.isArray(value)) return value.flatMap(separate).map(resolved);
    if (value === null || typeof value !== "object") return value;
    const lifted = typeof value[KEYS.operation] === "string" ? view[sources.source_operations]?.[value[KEYS.operation]] : undefined;
    const merged = lifted === undefined ? value : { ...lifted, ...value };
    return Object.fromEntries(Object.entries(merged).map(([key, inner]) => [key, resolved(typeof inner === "number" && Object.hasOwn(keyed, key) ? view[keyed[key]][String(inner)] : inner)]));
  };
  const members = Object.entries(view.members).map(([member, entry]) => {
    const at = requestAddress(member);
    const slot = at === undefined ? undefined : slots.get(`${at.location}:${at.path}`);
    return { member, ...(entry.required === undefined && slot !== undefined ? { required: requiredOf(slot) } : {}), ...entry };
  });
  return resolved({ ...Object.fromEntries(Object.entries(view).filter(([key]) => !tables.has(key))), members });
}

export function expandedForm(form) {
  const groups = rowsOf(form[names.member_groups], names.choose);
  return {
    ...form,
    [names.slots]: slotsOf(form),
    [names.required_wrappers]: rowsOf(form[names.required_wrappers], "path"),
    ...(form[names.member_groups] === undefined ? {} : { [names.member_groups]: groups }),
    [names.selectable_response_paths]: selectablePathsOf(form),
    [names.response_variants]: variantsOf(form),
    [names.file_downloads]: rowsOf(form[names.file_downloads], names.status),
    ...(form[names.value_sources] === undefined ? {} : { [names.value_sources]: valueSourcesOf(form) }),
  };
}
