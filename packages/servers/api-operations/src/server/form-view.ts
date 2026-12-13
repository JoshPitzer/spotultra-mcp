import { contractsConfig, isObject, sameJson, shared, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { rowsOf } from "../planning/catalog.js";
import { planningConfig } from "../planning/config.js";
import { table } from "../planning/reply-tables.js";
import { serverConfig } from "./config.js";
import { valueSourcesView, type RequiredOf } from "./sources-view.js";

const names = serverConfig.form.form;
const tables = planningConfig.refs.replies;
const contractKeys = contractsConfig.keys;
const { location_separator: locationSeparator } = shared.addresses;

type Shaper = (value: JsonValue, requiredOf: RequiredOf) => JsonValue | undefined;

function withoutEmpty(entry: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(entry).filter(([, value]) => Array.isArray(value) ? value.length > 0 : !isObject(value) || Object.keys(value).length > 0));
}

function requiredOf(slot: JsonObject): boolean {
  return slot[names.required] === true || slot[names.required_when_body_sent] === true;
}

function slotEntry(slot: JsonObject): JsonObject {
  const { [names.location]: location, [names.name]: name, [names.descriptor]: descriptor, ...rest } = slot;
  const derived = typeof location === "string" && typeof name === "string" && slot[names.key] === location + locationSeparator + name;
  const stated: JsonObject = { [names.name]: name ?? null, [names.required]: requiredOf(slot) };
  const described = isObject(descriptor) ? Object.fromEntries(Object.entries(descriptor).filter(([field, value]) => !sameJson(value, stated[field]))) : descriptor;
  return { ...rest, ...(derived ? {} : { [names.location]: location ?? null, [names.name]: name ?? null }), ...(described === undefined ? {} : { [names.descriptor]: described }) };
}

function memberGroups(value: JsonValue): JsonValue | undefined {
  const groups = rowsOf(value);
  const shown = table(groups.map(({ [names.says]: _says, ...group }) => group), names.group_columns, names.choose, names.group_columns);
  const says = groups.flatMap((group) => { const text = group[names.says]; return text === undefined ? [] : [[String(group[names.choose]), text] as const]; });
  return shown === undefined ? undefined : { ...shown, ...(says.length === 0 ? {} : { [names.says]: Object.fromEntries(says) }) };
}

function selectablePaths(variants: JsonValue | undefined): JsonValue[] {
  return [...new Set(rowsOf(variants).flatMap((variant) => { const paths = variant[names.selectable_paths]; return Array.isArray(paths) ? paths : []; }))];
}

const shapers: Readonly<Record<string, Shaper>> = {
  [names.slots]: (value) => table(rowsOf(value).map(slotEntry), names.slot_columns, names.key) ?? { [tables.columns]: [names.key, names.required, names.descriptor], [tables.rows]: [] },
  [names.required_wrappers]: (value) => table(rowsOf(value), [contractKeys.path, contractKeys.when], contractKeys.path),
  [names.member_groups]: memberGroups,
  [names.response_variants]: (value) => table(rowsOf(value).map(withoutEmpty), names.variant_columns, names.status),
  [names.file_downloads]: (value) => table(rowsOf(value).map(withoutEmpty), names.download_columns, names.status),
  [names.value_sources]: valueSourcesView,
};

export function formView(reply: JsonObject): JsonObject {
  if (isObject(reply.error)) return reply;
  const slots = new Map(rowsOf(reply[names.slots]).map((slot) => [String(slot[names.key]), slot]));
  const required: RequiredOf = (key) => { const slot = slots.get(key); return slot === undefined ? undefined : requiredOf(slot); };
  const derived = sameJson(selectablePaths(reply[names.response_variants]), reply[names.selectable_response_paths]);
  return Object.fromEntries(Object.entries(reply).flatMap(([key, value]) => {
    if (key === names.selectable_response_paths && derived) return [];
    const shape = shapers[key];
    const shown = shape === undefined ? value : shape(value, required);
    return shown === undefined ? [] : [[key, shown]];
  }));
}
