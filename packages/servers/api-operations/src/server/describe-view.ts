import { contractsConfig, isObject, shared, sourcesConfig, type CatalogEntry, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { serverConfig } from "./config.js";
import { formView } from "./form-view.js";
import { objects, same } from "./json-shape.js";

const names = serverConfig.form.describe;
const formNames = serverConfig.form.form;
const keys = contractsConfig.keys;
const sections: Readonly<Record<string, string>> = sourcesConfig.addresses.request_sections;
const contractRestates: Readonly<Record<string, string>> = names.contract_restates;
const formRestates: Readonly<Record<string, string>> = names.form_restates;
const { location_separator: locationSeparator, root: addressRoot } = shared.addresses;

interface Reduced {
  readonly node: JsonObject;
  readonly described: JsonObject;
}

function unrestated(object: JsonObject, entry: CatalogEntry, restates: Readonly<Record<string, string>>): JsonObject {
  const values: Readonly<Record<string, unknown>> = { ...entry };
  return Object.fromEntries(Object.entries(object).filter(([key, value]) => !(Object.hasOwn(restates, key) && same(value, values[restates[key]!]))));
}

function reducedMembers(nodes: readonly JsonValue[], described: readonly JsonValue[], deprecated: JsonObject): { readonly nodes: JsonValue[]; readonly described: JsonValue[] } {
  const matched = new Map<JsonValue, Reduced>();
  for (const node of nodes) {
    const twin = isObject(node) ? objects(described).find((entry) => entry[keys.name] === node[keys.name]) : undefined;
    if (isObject(node) && twin !== undefined) matched.set(node, reduced(node, twin, deprecated));
  }
  const twins = new Map([...matched.values()].map((entry) => [entry.described[keys.name], entry.described]));
  return {
    nodes: nodes.flatMap((node) => { const shown = matched.get(node)?.node ?? node; return isObject(shown) && Object.keys(shown).every((key) => key === keys.name) ? [] : [shown]; }),
    described: described.map((entry) => isObject(entry) ? twins.get(entry[keys.name]) ?? entry : entry),
  };
}

function reduced(node: JsonObject, described: JsonObject, deprecated: JsonObject): Reduced {
  const nested = new Map<string, { readonly node?: JsonValue; readonly described: JsonValue }>();
  const items = node[keys.items];
  const describedItems = described[keys.items];
  if (isObject(items) && isObject(describedItems)) {
    const inner = reduced(items, describedItems, deprecated);
    nested.set(keys.items, { ...(Object.keys(inner.node).length === 0 ? {} : { node: inner.node }), described: inner.described });
  }
  const members = node[keys.members];
  const describedMembers = described[keys.members];
  if (Array.isArray(members) && Array.isArray(describedMembers)) {
    const inner = reducedMembers(members, describedMembers, deprecated);
    nested.set(keys.members, { ...(inner.nodes.length === 0 ? {} : { node: inner.nodes }), described: inner.described });
  }
  const ref = node[keys.enum_ref];
  const listed = ref !== undefined && Object.hasOwn(described, names.deprecated_values) && same(described[names.deprecated_values], deprecated[String(ref)]);
  return {
    node: Object.fromEntries(Object.entries(node).flatMap(([key, value]) => {
      const inner = nested.get(key);
      if (inner !== undefined) return inner.node === undefined ? [] : [[key, inner.node]];
      return key !== keys.name && Object.hasOwn(described, key) && same(value, described[key]) ? [] : [[key, value]];
    })),
    described: Object.fromEntries(Object.entries(described).flatMap(([key, value]) => {
      if (listed && key === names.deprecated_values) return [];
      return [[key, nested.get(key)?.described ?? value]];
    })),
  };
}

function replaced(object: JsonObject, field: string, value: JsonValue | undefined): JsonObject {
  return Object.fromEntries(Object.entries(object).flatMap(([key, entry]) => key !== field ? [[key, entry]] : value === undefined ? [] : [[key, value]]));
}

function requestParameters(contract: JsonObject, slots: Map<string, JsonObject>, deprecated: JsonObject): JsonObject {
  const descriptorOf = (key: string): JsonObject | undefined => { const descriptor = slots.get(key)?.[formNames.descriptor]; return isObject(descriptor) ? descriptor : undefined; };
  const unstated = (node: JsonObject, key: string): JsonObject | undefined => {
    const slot = slots.get(key);
    const descriptor = descriptorOf(key);
    if (slot === undefined || descriptor === undefined) return node;
    const { node: rest, described } = reduced(node, descriptor, deprecated);
    slots.set(key, { ...slot, [formNames.descriptor]: described });
    return Object.keys(rest).every((field) => field === keys.name) ? undefined : rest;
  };
  const withMembers = (holder: JsonObject, location: string): JsonObject => {
    const members = holder[keys.members];
    if (!Array.isArray(members) || members.length === 0) return holder;
    const shown = members.flatMap((member): JsonValue[] => {
      if (!isObject(member)) return [member];
      const rest = unstated(member, location + locationSeparator + String(member[keys.name]));
      return rest === undefined ? [] : [rest];
    });
    return replaced(holder, keys.members, shown.length === 0 ? undefined : shown);
  };
  const section = (value: JsonObject, location: string): JsonObject => {
    const root = value[keys.root];
    if (!isObject(root)) return withMembers(value, location);
    const rootKey = location + locationSeparator + addressRoot;
    return withMembers(replaced(value, keys.root, descriptorOf(rootKey) === undefined ? withMembers(root, location) : unstated(root, rootKey)), location);
  };
  return Object.fromEntries(Object.entries(contract).flatMap(([name, value]) => {
    const location = sections[name];
    if (location === undefined || !isObject(value) || Object.keys(value).length === 0) return [[name, value]];
    const shown = section(value, location);
    return Object.keys(shown).length === 0 ? [] : [[name, shown]];
  }));
}

function responseVariants(contract: JsonObject, variants: JsonValue): JsonValue {
  const response = contract[keys.response];
  const declared = isObject(response) ? objects(response[keys.variants]) : [];
  if (!Array.isArray(variants)) return variants;
  return variants.map((variant) => {
    const twin = isObject(variant) ? declared.find((entry) => entry[keys.status] === variant[formNames.status]) : undefined;
    return isObject(variant) && twin !== undefined ? Object.fromEntries(Object.entries(variant).filter(([key, value]) => key === formNames.status || !(Object.hasOwn(twin, key) && same(value, twin[key])))) : variant;
  });
}

export function describeView(entry: CatalogEntry, description: JsonObject, form: JsonObject, deprecated: JsonObject): JsonObject {
  const declared = description[names.contract];
  const contract = isObject(declared) ? unrestated(declared, entry, contractRestates) : undefined;
  const reply = (shownContract: JsonValue | undefined, shownForm: JsonObject): JsonObject => ({
    ...Object.fromEntries(Object.entries(description).flatMap(([key, value]) => key === names.contract ? shownContract === undefined ? [] : [[key, shownContract]] : [[key, value]])),
    [names.form]: shownForm,
    ...(Object.keys(deprecated).length === 0 ? {} : { [names.deprecated_values]: deprecated }),
  });
  if (contract === undefined || isObject(form.error)) return reply(contract, form);
  const slots = new Map(objects(form[formNames.slots]).map((slot) => [String(slot[formNames.key]), slot]));
  const parameters = requestParameters(contract, slots, deprecated);
  const trimmed = Object.fromEntries(Object.entries(unrestated(form, entry, formRestates)).map(([key, value]) => [key, key === formNames.slots ? [...slots.values()] : key === formNames.response_variants ? responseVariants(contract, value) : value]));
  return reply(parameters, formView(trimmed));
}
