import assert from "node:assert/strict";
import test from "node:test";
import { sourcesConfig, valueSourceView } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { formView } from "../dist/src/server/form-view.js";
import { corpusSweep, sharedRuntime, signal } from "./support/corpus.mjs";
import { contractOf, liveOperations } from "./support/generate.mjs";
import { expandedForm, requiredOf, settings, slotsOf } from "./support/form-replies.mjs";

const id = "fabric/343";
const { contract_restates: restatedByCatalog, form_restates: formRestated } = settings.describe;

async function rawForm(runtime, operation) {
  const entry = runtime.catalog.entry(operation);
  const form = JSON.parse((await runtime.executor.form({ plane: entry.provider, id: entry.reference_id })).text);
  return form.code === undefined ? { ...form, value_sources: valueSourceView(runtime.sources, operation) } : undefined;
}

function filled(form) {
  const slots = form.slots.map((slot) => ({ ...slot, descriptor: { name: slot.name, required: requiredOf(slot), ...slot.descriptor } }));
  return { ...form, slots };
}

function withoutDeprecated(value) {
  if (Array.isArray(value)) return value.map(withoutDeprecated);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "deprecated_values").map(([key, entry]) => [key, withoutDeprecated(entry)]));
}

function covered(original, reduced, described, label) {
  for (const [key, value] of Object.entries(original)) {
    if (key === "name") continue;
    if (key === "items" && described?.items !== undefined) covered(value, reduced?.items ?? {}, described.items, `${label}.items`);
    else if (key === "members" && Array.isArray(described?.members)) {
      for (const member of value) {
        const twin = described.members.find((entry) => entry.name === member.name);
        const kept = (reduced?.members ?? []).find((entry) => entry.name === member.name);
        if (twin === undefined) assert.deepEqual(kept, member, `${label}.${member.name}`);
        else covered(member, kept ?? { name: member.name }, twin, `${label}.${member.name}`);
      }
    } else if (reduced !== undefined && Object.hasOwn(reduced, key)) assert.deepEqual(reduced[key], value, `${label}.${key}`);
    else assert.deepEqual(described?.[key], value, `${label}.${key}`);
  }
}

function sectionsOf(contract) {
  return Object.entries(sourcesConfig.addresses.request_sections).flatMap(([section, location]) => {
    const value = contract[section];
    if (value === undefined) return [];
    return [[location, value.members ?? []], [location, value.root?.members ?? []]];
  });
}

test("operation_form states each fact once: slots and response variants are tables, and the value sources refer to inputs and operations by key", async () => {
  const runtime = await sharedRuntime();
  const form = await operationHandlers.operation_form(runtime, { id }, signal);
  assert.deepEqual(form.slots.columns, ["key", "required", "descriptor"]);
  assert.deepEqual(form.slots.rows[0], ["path:workspaceId", true, { type: "string", format: "uuid" }]);
  assert.equal(Object.hasOwn(form, "selectable_response_paths"), false);
  assert.deepEqual(form.response_variants.columns, ["status", "lifecycle", "selectable_paths"]);
  for (const empty of ["required_wrappers", "file_downloads"]) assert.equal(Object.hasOwn(form, empty), false, empty);
  const sources = form.value_sources;
  assert.deepEqual(Object.keys(sources.members), ["path_parameters:workspaceId", "query_parameters:type", "query_parameters:recursive", "query_parameters:rootFolderId", "query_parameters:include"]);
  for (const [member, entry] of Object.entries(sources.members)) assert.equal(Object.hasOwn(entry, "required"), false, member);
  assert.deepEqual(Object.keys(sources.members["path_parameters:workspaceId"].source), ["operation", "handed_over_by"]);
  assert.equal(sources.source_operations["fabric/106"].collection, "/v1/workspaces");
  assert.deepEqual(Object.keys(sources.pagings), ["1"]);
  const text = JSON.stringify(form);
  for (const fact of ['"/v1/workspaces"', '"Data Activator"', '"response:continuationUri"', '"response:value[].defaultIdentity.userDetails.userPrincipalName"', '"path_parameters:itemId"']) assert.equal(text.split(fact).length, 2, fact);
  assert.deepEqual(expandedForm(formView(await rawForm(runtime, id))), filled(await rawForm(runtime, id)));
});

test("the normalized form loses no fact: expanding it gives back the executor's form and the corpus's value sources, for every operation", corpusSweep, async () => {
  const runtime = await sharedRuntime();
  let compared = 0;
  for (const operation of liveOperations) {
    const raw = await rawForm(runtime, operation);
    if (raw === undefined) continue;
    assert.deepEqual(expandedForm(formView(raw)), filled(raw), operation);
    compared += 1;
  }
  assert.ok(compared > 1000, `${compared} forms`);
});

test("operation_describe states each parameter and response fact once: the contract keeps what the record and the form do not state", async () => {
  const runtime = await sharedRuntime();
  const described = await operationHandlers.operation_describe(runtime, { id }, signal);
  const form = await operationHandlers.operation_form(runtime, { id }, signal);
  for (const key of Object.keys(restatedByCatalog)) assert.equal(Object.hasOwn(described.contract, key), false, key);
  for (const key of Object.keys(formRestated)) assert.equal(Object.hasOwn(described.form, key), false, key);
  assert.equal(described.operation, "Items_ListItems");
  assert.equal(Object.hasOwn(described.contract, "path_parameters"), false);
  assert.deepEqual(described.contract.query_parameters, { members: [{ name: "include", items: { enum_ref: 217 } }] });
  assert.deepEqual(described.contract.response, contractOf(id).response);
  assert.deepEqual(described.form.slots, form.slots);
  assert.deepEqual(described.form.response_variants.columns, ["status", "selectable_paths"]);
  assert.deepEqual(described.form.value_sources, form.value_sources);
  assert.ok(Object.keys(described.documents).length > 0);
});

test("operation_describe loses no fact: each contract field it leaves out is stated by the record or by the form's slot, for every operation", corpusSweep, async () => {
  const runtime = await sharedRuntime();
  let compared = 0;
  for (const operation of liveOperations) {
    const described = await operationHandlers.operation_describe(runtime, { id: operation }, signal);
    if (described.form?.slots === undefined) continue;
    const entry = runtime.catalog.entry(operation);
    const original = contractOf(operation);
    for (const [key, value] of Object.entries(original)) {
      if (!Object.hasOwn(described.contract, key) && Object.hasOwn(restatedByCatalog, key)) assert.equal(value, entry[restatedByCatalog[key]], `${operation} ${key}`);
      else if (!Object.hasOwn(sourcesConfig.addresses.request_sections, key)) assert.deepEqual(described.contract[key], value, `${operation} ${key}`);
      else {
        const { members: _members, root, ...rest } = value;
        const { members: _shownMembers, root: shownRoot, ...shownRest } = described.contract[key] ?? {};
        assert.deepEqual(shownRest, rest, `${operation} ${key}`);
        if (root !== undefined && !slotsOf(described.form).some((slot) => slot.key === "body:$root")) {
          const { members: _rootMembers, ...rootRest } = root;
          const { members: _shownRootMembers, ...shownRootRest } = shownRoot ?? {};
          assert.deepEqual(shownRootRest, rootRest, `${operation} ${key} root`);
        }
      }
    }
    const slots = new Map(slotsOf(described.form).map((slot) => [slot.key, slot]));
    const reduced = new Map(sectionsOf(described.contract).flatMap(([location, members]) => members.map((member) => [`${location}:${member.name}`, member])));
    for (const [location, members] of sectionsOf(original)) {
      for (const member of members) {
        const key = `${location}:${member.name}`;
        const slot = slots.get(key);
        if (slot === undefined) assert.deepEqual(reduced.get(key), member, `${operation} ${key}`);
        else covered(member, reduced.get(key) ?? { name: member.name }, slot.descriptor, `${operation} ${key}`);
      }
    }
    const root = slots.get("body:$root");
    if (root !== undefined && original.body?.root !== undefined) covered(original.body.root, described.contract.body?.root ?? {}, root.descriptor, `${operation} body root`);
    const form = await operationHandlers.operation_form(runtime, { id: operation }, signal);
    assert.deepEqual(withoutDeprecated(slotsOf(described.form)), withoutDeprecated(slotsOf(form)), operation);
    compared += 1;
  }
  assert.ok(compared > 1000, `${compared} operations`);
});
