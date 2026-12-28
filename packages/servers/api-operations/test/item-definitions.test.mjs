import assert from "node:assert/strict";
import test from "node:test";
import { readItemDefinition } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, readCorpusJson } from "./support/corpus.mjs";
import { liveOperations, valueSourceOf } from "./support/generate.mjs";
import { rowsOf } from "./support/plan-groups.mjs";
import { fakeService } from "./support/service.mjs";
import { refusedRef } from "./support/refusals.mjs";

const linkOf = (id) => valueSourceOf(id).content?.find((entry) => entry.definition_ref !== undefined);
const linked = liveOperations.filter((id) => linkOf(id) !== undefined);
const definitionFile = (id, ...path) => readCorpusJson("items/definition", String(id), ...path);
const formatOf = (part) => part.formats === undefined ? {} : { "g1/body:definition.format": { value: part.formats[0] } };
const describedIn = (id) => definitionFile(id, "definition.json").parts.filter((part) => part.described === true).map((part) => part.path);
const caseOf = (id) => linkOf(id).replaces === true ? "update" : "create";
const textOf = { create: "on_create", update: "on_update" };

function statedFor(cases, { document: _document, id: _id, described: _described, required_on: requiring, formats, members, parts, ...stated }) {
  for (const [name, key] of Object.entries(textOf)) if (!cases.includes(name)) delete stated[key];
  if (requiring !== undefined && cases.length === 2) stated.required_on = requiring;
  else if (cases.includes(requiring)) stated.required = true;
  if (formats !== undefined) stated["definition.format"] = formats;
  return { ...stated, ...(members === undefined ? {} : { members: members.map((member) => statedFor(cases, member)) }), ...(parts === undefined ? {} : { parts: parts.map((part) => statedFor(cases, part)) }) };
}

function untabled(value) {
  if (Array.isArray(value) || value === null || typeof value !== "object") return value;
  const listed = (table) => (Array.isArray(table) ? table : rowsOf(table)).map((row) => Object.fromEntries(Object.entries(row).filter(([, entry]) => entry !== null).map(([key, entry]) => [key, key === "members" ? listed(entry) : entry])));
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, ["members", "parts", "placeholders"].includes(key) ? listed(entry) : entry]));
}
const plan = (api, operations, answers = {}) => operationHandlers.operation_plan(api, { goal: { operations }, answers });

test("a plan names the definition its unanswered parts take, and states a shared one once", async (t) => {
  const api = await corpusRuntime(t, fakeService([]));
  assert.ok(linked.length > 0);
  const byDefinition = Map.groupBy(linked, (id) => linkOf(id).definition_ref);
  for (const [definition, operations] of byDefinition) {
    for (const id of operations) {
      const reply = await plan(api, [id]);
      assert.deepEqual(Object.keys(reply.definitions), [String(definition)], id);
      const shown = reply.definitions[definition];
      const paths = rowsOf(shown.parts).map((part) => part.path);
      assert.deepEqual(paths, definitionFile(definition, "definition.json").parts.map((part) => part.path), id);
      assert.deepEqual(Object.keys(shown.contents ?? {}), describedIn(definition), id);
      assert.equal(/"(?:described|document)"/u.test(JSON.stringify(shown)), false, id);
      const list = rowsOf(reply.written_lists).find((entry) => entry.definition === definition);
      const answered = await plan(api, [id], { [list.ref]: { each: [{ path: paths[0], payload: "e30=", payloadType: "InlineBase64" }] }, ...formatOf(definitionFile(definition, "definition.json").parts[0]) });
      assert.equal(answered.definitions, undefined, id);
    }
    const together = await plan(api, operations);
    assert.deepEqual(Object.keys(together.definitions), [String(definition)]);
    assert.equal(rowsOf(together.written_lists).filter((entry) => entry.definition === definition).length, operations.length);
  }
});

test("every rule of every definition is in the plan of its case and in no other, and a plan for both cases shows both", async (t) => {
  const api = await corpusRuntime(t, fakeService([]));
  const seen = { create: 0, update: 0, required_on: 0 };
  for (const [definition, operations] of Map.groupBy(linked, (id) => linkOf(id).definition_ref)) {
    const sources = { whole: definitionFile(definition, "definition.json"), contents: Object.fromEntries(describedIn(definition).map((path) => [path, definitionFile(definition, "parts", path)])) };
    const expected = (cases) => ({ ...statedFor(cases, sources.whole), ...(describedIn(definition).length ? { contents: Object.fromEntries(Object.entries(sources.contents).map(([path, file]) => [path, statedFor(cases, file)])) } : {}) });
    const shown = async (ids) => {
      const { contents, ...whole } = (await plan(api, ids)).definitions[definition];
      return { ...untabled(whole), ...(contents === undefined ? {} : { contents: Object.fromEntries(Object.entries(contents).map(([path, file]) => [path, untabled(file)])) }) };
    };
    assert.deepEqual([...new Set(operations.map(caseOf))].sort(), ["create", "update"], String(definition));
    for (const id of operations) assert.deepEqual(await shown([id]), expected([caseOf(id)]), id);
    assert.deepEqual(await shown(operations), expected(["create", "update"]), String(definition));
    const text = JSON.stringify(sources);
    for (const [name, key] of Object.entries(textOf)) seen[name] += text.split(`"${key}":`).length - 1;
    seen.required_on += text.split('"required_on":').length - 1;
  }
  t.diagnostic(JSON.stringify(seen));
  assert.ok(Object.values(seen).every((count) => count > 0), JSON.stringify(seen));
});

test("a plan whose operations take no described definition shows none", async (t) => {
  const api = await corpusRuntime(t, fakeService([]));
  const other = liveOperations.find((id) => valueSourceOf(id).content !== undefined && linkOf(id) === undefined);
  const reply = await plan(api, [other]);
  assert.equal(reply.definitions, undefined);
  assert.equal(JSON.stringify(reply).includes('"definition"'), false);
});

const folder = "items/definition/1";
const invented = {
  [`${folder}/definition.json`]: {
    document: "item-definition", id: 1, note: "whole", on_create: "make whole", on_update: "warn whole",
    parts: [{ path: "a/{page}.json", required_on: "create", described: true, note: "part", on_create: "make part", on_update: "warn part" }, { path: "b.xml", described: true }, { path: "c" }],
    placeholders: [{ name: "page", pattern: "^x$", note: "the page" }],
  },
  [`${folder}/parts/a/{page}.json`]: { document: "item-definition-part", id: 1, type: "array", note: "file", on_create: "make file", on_update: "warn file", members: [{ name: "m", type: "string", required_on: "update", on_create: "make member", on_update: "warn member" }] },
  [`${folder}/parts/b.xml`]: { document: "item-definition-part", id: 1, members: [] },
};

function withDefinition(api, id, files) {
  const read = async (path) => JSON.stringify(files[path]);
  const itemDefinition = (ref) => ref === id ? readItemDefinition(read, 1) : api.planning.itemDefinition(ref);
  return { ...api, planning: { ...api.planning, itemDefinition } };
}

test("a plan shows notes, placeholders and root types, and every rule for one case only where the operation has that case", async (t) => {
  const real = await corpusRuntime(t, fakeService([]));
  for (const replaces of [true, false]) {
    const id = linked.find((operation) => (linkOf(operation).replaces === true) === replaces);
    const { definition_ref: ref } = linkOf(id);
    const shown = (await plan(withDefinition(real, ref, invented), [id])).definitions[ref];
    const held = (place) => replaces ? { on_update: `warn ${place}` } : { on_create: `make ${place}` };
    assert.equal(shown.note, "whole");
    assert.deepEqual([shown.on_create, shown.on_update], [held("whole").on_create, held("whole").on_update]);
    assert.deepEqual(rowsOf(shown.placeholders), [{ name: "page", pattern: "^x$", note: "the page" }]);
    const [first] = rowsOf(shown.parts);
    assert.deepEqual([first.path, first.note, first.on_create, first.on_update, first.required], ["a/{page}.json", "part", held("part").on_create, held("part").on_update, replaces ? undefined : true]);
    const { members, ...file } = shown.contents["a/{page}.json"];
    assert.deepEqual(file, { type: "array", note: "file", ...held("file") });
    assert.deepEqual(rowsOf(members), [{ name: "m", type: "string", ...(replaces ? { required: true } : {}), ...held("member") }]);
    assert.deepEqual(shown.contents["b.xml"], { members: [] });
    assert.deepEqual([/warn/gu, /make/gu].map((word) => JSON.stringify(shown).match(word)?.length ?? 0), replaces ? [4, 0] : [0, 4]);
  }
});

test("a definition that cannot be used is named as unavailable where it is taken, and nowhere else", async (t) => {
  const real = await corpusRuntime(t, fakeService([]));
  const [id] = linked;
  const { definition_ref: ref } = linkOf(id);
  const other = linked.find((operation) => linkOf(operation).definition_ref !== ref);
  const file = `${folder}/parts/b.xml`;
  const api = withDefinition(real, ref, { ...invented, [file]: { members: "none" } });
  const reply = await plan(api, [id, other]);
  assert.deepEqual([reply.definitions[ref].status, reply.definitions[ref].code], ["unavailable", "item_definition_unavailable"]);
  assert.ok(reply.definitions[ref].reason.includes(file), reply.definitions[ref].reason);
  assert.deepEqual(Object.keys(reply.definitions[ref]), ["status", "code", "reason"]);
  assert.deepEqual(reply.definitions[linkOf(other).definition_ref], (await plan(real, [other])).definitions[linkOf(other).definition_ref]);
  assert.ok(rowsOf(reply.written_lists).some((list) => list.definition === ref));
  assert.deepEqual((await plan(api, [other])).definitions, (await plan(real, [other])).definitions);
});

const candidates = ["name", "v10", "load.py", "tools.whl", "test set", "2nd set", "1.0.0"];
const nameExample = (form) => { const fits = (text) => form === undefined || new RegExp(form, "u").test(text); return [candidates.find(fits), candidates.find((text) => !fits(text))]; };
const named = (path, placeholders = []) => path.replaceAll(/\{[^}]+\}/gu, (whole) => nameExample(placeholders.find(({ name }) => `{${name}}` === whole)?.pattern)[0]);
const formatRef = "g1/body:definition.format";
const sending = (paths, format) => ({ "g1/body:definition.parts": { each: paths.map((path) => ({ path, payload: "e30=" })) }, ...(format === undefined ? {} : { [formatRef]: { value: format } }) });

test("a file is sent only with a format its entry gives it: a stated wrong one is refused, and one left out is filled in where the service would apply another, for every entry and operation", async (t) => {
  const api = await corpusRuntime(t, fakeService([]));
  const seen = { taken: 0, refused: 0, filled: 0, unstated: 0 };
  for (const id of linked) {
    const { parts, placeholders } = definitionFile(linkOf(id).definition_ref, "definition.json");
    const formats = [...new Set(parts.flatMap((part) => part.formats ?? []))];
    const omission = valueSourceOf(id).members.find((member) => `g1/${member.member}` === formatRef)?.if_omitted?.value;
    for (const part of parts.filter((entry) => entry.formats !== undefined)) for (const format of [undefined, ...formats, formats[0].toUpperCase()]) {
      const inForce = format ?? omission;
      const path = named(part.path, placeholders);
      const attempt = plan(api, [id], sending([path], format));
      if (format === undefined && omission !== undefined && !part.formats.includes(omission)) {
        assert.deepEqual(rowsOf((await attempt).read_as), [{ ref: formatRef, value: part.formats[0], word: path }], id);
        seen.filled += 1;
        continue;
      }
      if (inForce === undefined || part.formats.some((name) => name.toLowerCase() === inForce.toLowerCase())) {
        await attempt;
        seen[inForce === undefined ? "unstated" : "taken"] += 1;
        continue;
      }
      await assert.rejects(attempt, (error) => {
        assert.deepEqual([error.code, refusedRef(error)], ["answers_refused", formatRef], id);
        for (const text of [path, ...part.formats, inForce]) assert.ok(error.message.includes(text), error.message);
        return true;
      }, `${id} ${path} ${format}`);
      seen.refused += 1;
    }
  }
  t.diagnostic(JSON.stringify(seen));
  assert.ok(Object.values(seen).every((count) => count > 0), JSON.stringify(seen));
});

test("a file without formats, one the entry does not list and a list with one wrong file are each held to their own rule", async (t) => {
  const real = await corpusRuntime(t, fakeService([]));
  const id = linked.find((operation) => definitionFile(linkOf(operation).definition_ref, "definition.json").parts.some((part) => part.formats !== undefined));
  const parts = [{ path: "one.a", formats: ["A"] }, { path: "{name}.b", formats: ["B"] }, { path: "free.b" }, { path: "deep/{name}.b", formats: ["B"] }];
  const api = withDefinition(real, linkOf(id).definition_ref, { [`${folder}/definition.json`]: { document: "item-definition", id: 1, parts } });
  for (const paths of [["one.a"], ["free.b", "one.a"], ["other/x.b"], ["oneXa"], ["deep/more/x.b"]]) await plan(api, [id], sending(paths, "A"));
  for (const [paths, wrong] of [[["free.b", "x.b"], "x.b"], [["deep/x.b"], "deep/x.b"]]) await assert.rejects(plan(api, [id], sending(paths, "A")), (error) => error.message.includes(`${wrong} `) && refusedRef(error) === formatRef);
});

const refusedFor = (ref, texts) => (error) => {
  assert.deepEqual([error.code, refusedRef(error)], ["answers_refused", ref], error.message);
  for (const text of texts) assert.ok(error.message.includes(text), `${error.message} lacks ${text}`);
  return true;
};

test("files that no format takes together are refused with their formats, whatever format is given, for every entry and operation", async (t) => {
  const api = await corpusRuntime(t, fakeService([]));
  let pairs = 0;
  for (const id of linked) {
    const { parts: described, placeholders } = definitionFile(linkOf(id).definition_ref, "definition.json");
    const parts = described.filter((part) => part.formats !== undefined);
    for (const [at, first] of parts.entries()) for (const second of parts.slice(at + 1).filter((part) => !part.formats.some((name) => first.formats.includes(name)))) {
      const paths = [named(first.path, placeholders), named(second.path, placeholders)];
      for (const format of [undefined, first.formats[0], second.formats[0]]) {
        await assert.rejects(plan(api, [id], sending(paths, format)), refusedFor("g1/body:definition.parts[].path", [`${paths[0]} (${first.formats.join(", ")})`, `${paths[1]} (${second.formats.join(", ")})`]), `${id} ${paths} ${format}`);
      }
      pairs += 1;
    }
  }
  t.diagnostic(String(pairs));
  assert.ok(pairs > 0);
});

test("files that each share a format with every other but none with all are refused together, and a format that takes all of them is accepted", async (t) => {
  const real = await corpusRuntime(t, fakeService([]));
  const id = linked.find((operation) => definitionFile(linkOf(operation).definition_ref, "definition.json").parts.some((part) => part.formats !== undefined));
  const parts = [{ path: "one", formats: ["A", "B"] }, { path: "two", formats: ["B", "C"] }, { path: "three", formats: ["C", "A"] }, { path: "free" }];
  const api = withDefinition(real, linkOf(id).definition_ref, { [`${folder}/definition.json`]: { document: "item-definition", id: 1, parts } });
  await plan(api, [id], sending(["one", "free", "two"], "B"));
  await assert.rejects(plan(api, [id], sending(["one", "two", "free", "three"], "B")), refusedFor("g1/body:definition.parts[].path", ["one (A, B), two (B, C), three (C, A)"]));
});

const pathRef = "g1/body:definition.parts[].path";
test("a file whose name breaks the rule its item definition gives for it is refused with the file, the name and the rule, and one that keeps it is not, for every rule and operation", async (t) => {
  const api = await corpusRuntime(t, fakeService([]));
  const seen = new Set();
  for (const id of linked) {
    const { parts, placeholders = [] } = definitionFile(linkOf(id).definition_ref, "definition.json");
    for (const { name, pattern: form, refused_extensions: extensions = [] } of placeholders.filter((entry) => entry.pattern !== undefined)) {
      const [kept, broken] = nameExample(form);
      assert.notEqual(kept, undefined, form);
      for (const part of parts.filter((entry) => entry.path.includes(`{${name}}`))) {
        const path = (text) => named(part.path.replace(`{${name}}`, text), placeholders);
        const send = (text) => plan(api, [id], sending([path(text)], part.formats?.[0]));
        await send(kept);
        if (broken !== undefined) await assert.rejects(send(broken), refusedFor(pathRef, [path(broken), broken, `{${name}}`, form]), `${id} ${path(broken)}`);
        for (const extension of extensions) await assert.rejects(send(`tools${extension}`), refusedFor(pathRef, [path(`tools${extension}`), `must not end in ${extension}`]), id);
        if (broken !== undefined) seen.add(`${id} ${name}`);
      }
    }
  }
  t.diagnostic([...seen].join(", "));
  assert.ok(seen.size >= 10, String(seen.size));
});

test("every misnamed file is named at once, a path that another part of the definition takes is allowed, and so is one that no part describes", async (t) => {
  const real = await corpusRuntime(t, fakeService([]));
  const id = linked[0];
  const definition = { document: "item-definition", id: 1, parts: [{ path: "a/{strict}.x" }, { path: "b/{strict}/{free}" }, { path: "a/{free}" }, { path: "c/{strict}" }], placeholders: [{ name: "strict", pattern: "^[a-z]+$" }] };
  const api = withDefinition(real, linkOf(id).definition_ref, { [`${folder}/definition.json`]: definition });
  for (const path of ["a/ONE.x", "a/one.x", "b/one/ANY", "other/ONE", "c/more/ONE", "c/one"]) await plan(api, [id], sending([path]));
  await assert.rejects(plan(api, [id], sending(["b/ONE/any", "c/one", "c/TWO"])), refusedFor(pathRef, ["b/ONE/any has the name ONE where its item definition has {strict}", "it must match \"^[a-z]+$\"; the file c/TWO has the name TWO", "In tests Fabric refused files with such names or could not use them"]));
});

test("a wrong file name and a wrong format are refused in one reply", async (t) => {
  const real = await corpusRuntime(t, fakeService([]));
  const id = linked.find((operation) => definitionFile(linkOf(operation).definition_ref, "definition.json").parts.some((part) => part.formats !== undefined));
  const definition = { document: "item-definition", id: 1, parts: [{ path: "a/{strict}", formats: ["A"] }], placeholders: [{ name: "strict", pattern: "^[a-z]+$" }] };
  const api = withDefinition(real, linkOf(id).definition_ref, { [`${folder}/definition.json`]: definition });
  await assert.rejects(plan(api, [id], sending(["a/ONE"], "B")), (error) => {
    for (const text of ["a/ONE has the name ONE", "a/ONE goes only with the format A, not with B"]) assert.ok(JSON.stringify([error.message, error.details]).includes(text), JSON.stringify([error.message, error.details]));
    return error.code === "answers_refused";
  });
});
