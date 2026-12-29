import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { sourcesConfig } from "@spotultra/server-core";
import { corpusSweep, sharedRuntime, signal } from "./support/corpus.mjs";
import { contractOf, liveOperations } from "./support/generate.mjs";
import { expandedForm, settings, slotsOf, variantsOf } from "./support/form-replies.mjs";

const formViewUrl = new URL("../dist/src/server/form-view.js", import.meta.url).href;
const { formView } = await import(formViewUrl);
const shapedForms = [];
mock.module(formViewUrl, { namedExports: { formView: (reply) => { shapedForms.push(reply); return formView(reply); } } });
const { operationHandlers } = await import("../dist/src/server/operations.js");

const id = "fabric/343";
const names = settings.describe;
const sections = sourcesConfig.addresses.request_sections;

async function formWithInput(runtime, operation) {
  shapedForms.length = 0;
  const reply = await operationHandlers.operation_form(runtime, { id: operation }, signal);
  return { reply, input: shapedForms[0] };
}

function withDeprecated(value, deprecated) {
  if (Array.isArray(value)) return value.map((entry) => withDeprecated(entry, deprecated));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => key === "enum_ref" ? [names.deprecated_values, deprecated[String(entry)]] : [key, withDeprecated(entry, deprecated)]));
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
  return Object.entries(sections).flatMap(([section, location]) => {
    const value = contract[section];
    if (value === undefined) return [];
    return [[location, value.members ?? []], [location, value.root?.members ?? []]];
  });
}

test("operation_form states each fact once: slots and response variants are tables, and the value sources refer to inputs and operations by key", async () => {
  const runtime = await sharedRuntime();
  const { reply: form, input } = await formWithInput(runtime, id);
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
  assert.ok(Array.isArray(sources.members["query_parameters:rootFolderId"].source.handed_over_by[0].context));
  const text = JSON.stringify(form);
  for (const fact of ['"/v1/workspaces"', '"Data Activator"', '"response:continuationUri"', '"response:value[].defaultIdentity.userDetails.userPrincipalName"']) assert.equal(text.split(fact).length, 2, fact);
  assert.deepEqual(expandedForm(form), input);
});

test("the normalized form loses no fact: expanding operation_form's reply gives back exactly the form it was made from, for every operation", corpusSweep, async () => {
  const runtime = await sharedRuntime();
  let compared = 0;
  for (const operation of liveOperations) {
    const { reply, input } = await formWithInput(runtime, operation);
    if (reply.error !== undefined) continue;
    assert.deepEqual(expandedForm(reply), input, operation);
    compared += 1;
  }
  assert.ok(compared > 1000, `${compared} forms`);
});

test("operation_describe states each parameter and response fact once: the contract keeps what the record and the form do not state", async () => {
  const runtime = await sharedRuntime();
  const described = await operationHandlers.operation_describe(runtime, { id }, signal);
  const { reply: form } = await formWithInput(runtime, id);
  for (const key of ["plane", "operation", "method", "path", "host", "execution_identity"]) assert.equal(Object.hasOwn(described.contract, key), false, key);
  assert.equal(described.contract.spotultra_id, "343");
  for (const key of ["plane", "id", "operation", "method", "effect", "execution_identity"]) assert.equal(Object.hasOwn(described.form, key), false, key);
  assert.equal(described.operation, "Items_ListItems");
  assert.equal(described.provider, form.plane);
  assert.equal(Object.hasOwn(described.contract, "path_parameters"), false);
  assert.deepEqual(described.contract.query_parameters, { members: [{ name: "include", items: { enum_ref: 217 } }] });
  assert.deepEqual(described.contract.response, contractOf(id).response);
  assert.deepEqual(described.form.slots, form.slots);
  assert.deepEqual(described.form.response_variants.columns, ["status", "selectable_paths"]);
  assert.deepEqual(described.form.value_sources, form.value_sources);
  assert.ok(Object.keys(described.documents).length > 0);
});

test("operation_describe loses no fact: each field it leaves out of the contract or the form is stated elsewhere in its reply, for every operation", corpusSweep, async () => {
  const runtime = await sharedRuntime();
  let compared = 0;
  for (const operation of liveOperations) {
    const described = await operationHandlers.operation_describe(runtime, { id: operation }, signal);
    if (described.form?.slots === undefined) continue;
    const { reply: form } = await formWithInput(runtime, operation);
    const original = contractOf(operation);
    for (const [key, value] of Object.entries(original)) {
      if (Object.hasOwn(sections, key)) {
        const { members: _members, root, ...rest } = value;
        const { members: _shownMembers, root: shownRoot, ...shownRest } = described.contract[key] ?? {};
        assert.deepEqual(shownRest, rest, `${operation} ${key}`);
        if (root !== undefined && !slotsOf(described.form).some((slot) => slot.key === "body:$root")) {
          const { members: _rootMembers, ...rootRest } = root;
          const { members: _shownRootMembers, ...shownRootRest } = shownRoot ?? {};
          assert.deepEqual(shownRootRest, rootRest, `${operation} ${key} root`);
        }
      } else assert.deepEqual(described.contract[key] ?? described[key], value, `${operation} ${key}`);
    }
    for (const [key, value] of Object.entries(form)) {
      if (Object.hasOwn(described.form, key)) continue;
      const stated = key === names.form_plane ? described[names.record_provider] : key === names.form_id ? described.contract.spotultra_id : described[key];
      assert.deepEqual(stated, value, `${operation} form ${key}`);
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
    const timeless = ({ durationMs: _duration, ...metrics }) => metrics;
    for (const [key, value] of Object.entries(described.form)) {
      if (key === "slots" || key === "response_variants") continue;
      if (key === "execution_metrics") assert.deepEqual(timeless(value), timeless(form[key]), `${operation} ${key}`);
      else assert.deepEqual(value, form[key], `${operation} ${key}`);
    }
    assert.deepEqual(withDeprecated(slotsOf(described.form), described.deprecated_values ?? {}), slotsOf(form), operation);
    const declared = original.response?.variants ?? [];
    assert.deepEqual(variantsOf(described.form).map((variant) => ({ ...variant, lifecycle: variant.lifecycle ?? declared.find((entry) => entry.status === variant.status)?.lifecycle })), variantsOf(form), operation);
    compared += 1;
  }
  assert.ok(compared > 1000, `${compared} operations`);
});

test("a form states what operations have in common once: neighbours that differ only in their operation are one entry, and one alone stays as it is", async () => {
  const runtime = await sharedRuntime();
  const { reply, input } = await formWithInput(runtime, "fabric/370");
  const given = input.value_sources.members.find((entry) => entry.member === "path_parameters:itemId").source;
  const { source } = reply.value_sources.members["path_parameters:itemId"];
  for (const list of ["handed_over_by", "held_by"]) {
    assert.ok(given[list].length > 1, list);
    assert.deepEqual(source[list].map((entry) => entry.operations), [given[list].map((entry) => entry.operation)], list);
    assert.equal(source[list].some((entry) => Object.hasOwn(entry, "operation")), false, list);
  }
  assert.deepEqual(reply.value_sources.members["path_parameters:workspaceId"].source.handed_over_by, [{ operation: "fabric/107", returns: "response:id" }]);
  assert.deepEqual(expandedForm(reply), input);
});

test("a form states each reason once, however many lists it stands for", async () => {
  const runtime = await sharedRuntime();
  const table = settings.value_sources.reasons;
  const reasonsOf = (value, found = []) => {
    if (value === null || typeof value !== "object") return found;
    for (const [key, entry] of Object.entries(value)) {
      if (key === "reason" && typeof entry === "string") found.push(entry);
      else if (key !== table) reasonsOf(entry, found);
    }
    return found;
  };
  let repeated = 0;
  for (const operation of ["fabric/515", "fabric/369", id]) {
    const { reply, input } = await formWithInput(runtime, operation);
    const before = reasonsOf(input.value_sources);
    const written = reasonsOf(reply.value_sources);
    assert.equal(new Set(written).size, written.length, operation);
    const several = new Set(before.filter((reason, index) => before.indexOf(reason) !== index));
    repeated += several.size;
    assert.deepEqual(new Set(Object.values(reply.value_sources[table] ?? {})), several, operation);
  }
  assert.ok(repeated > 0);
});
