import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { executorSettings } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { projectOperationResponse } from "../dist/src/responses/project.js";

const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));
const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, new URL("./support/settings.json", import.meta.url)));
const corpusJson = (...names) => JSON.parse(readFileSync(join(corpusRoot, ...names), "utf8"));
const limits = executorSettings.limits.projection;
const refused = (error) => error.message === "Operation contract is invalid";

const typed = (value, items) => ({ value, members: ["values"], required: ["values"], member_types: [{ path: "values", type: "array", items }] });
const texts = typed("Texts", { type: "string" });
const numbers = typed("Numbers", { type: "number", format: "double" });
const pairs = typed("Pairs", { type: "array", items: { type: "integer" } });
const none = { value: "None", members: [], required: [] };
const values = { name: "values", type: "array", always_present: false, items: { type: "discriminated_items" } };

function envelope(method, extra) {
  return { document: "operation-contract", plane: "Fabric", spotultra_id: "1", operation: "Things", method, path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either", ...extra };
}

const load = (branches, member = values) => loadOperationContractJson(JSON.stringify(envelope("GET", {
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "kind", type: "string", always_present: false }, member], discriminators: [{ path: "kind", ownership: "derived", branches }] }] },
})), executorSettings.contract);
const project = (contract, raw, runtime = {}) => projectOperationResponse(contract, raw, { select: [] }, { limits, status: 200, ...runtime });

test("a reply is held to the elements its branch gives, and they are returned as sent", () => {
  const contract = load([texts, numbers, pairs, none]);
  assert.deepEqual(contract.selectablePaths, ["response:kind", "response:values[]"]);
  for (const raw of [{ kind: "Texts", values: ["a", "b"] }, { kind: "Numbers", values: [1, 2.5] }, { kind: "Pairs", values: [[1, 2], [3, 4]] }, { kind: "Texts", values: [] }, { kind: "None" }, {}]) {
    const result = project(contract, raw);
    assert.equal(result.outcome, "projected", JSON.stringify(raw));
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), raw);
  }
  for (const raw of [{ kind: "Texts", values: [1] }, { kind: "Numbers", values: ["1"] }, { kind: "Numbers", values: [[1]] }, { kind: "Pairs", values: [1] }, { kind: "Pairs", values: [["1"]] }, { kind: "Texts", values: "a" }, { kind: "Texts" }, { kind: "None", values: ["a"] }, { values: ["a"] }]) {
    assert.equal(project(contract, raw).code, "response_contract_violation", JSON.stringify(raw));
  }
});

test("a contract that gives such elements incompletely or in the wrong place is refused", () => {
  const changed = (change) => { const branch = structuredClone(texts); change(branch.member_types[0], branch); return branch; };
  assert.throws(() => load([texts]), refused);
  assert.throws(() => load([texts, { ...texts, value: "Again" }]), refused);
  assert.throws(() => load([texts, changed((_type, branch) => { branch.value = "B"; delete branch.member_types; })]), refused);
  assert.throws(() => load([numbers, changed((type) => { delete type.items; })]), refused);
  assert.throws(() => load([numbers, changed((type) => { type.format = "x"; })]), refused);
  assert.throws(() => load([numbers, changed((type) => { type.type = "string"; })]), refused);
  assert.throws(() => load([numbers, changed((type) => { type.type = "string"; delete type.items; })]), refused);
  for (const items of [{ type: "object" }, { type: "array" }, { type: "string", items: { type: "string" } }, { type: "array", format: "x", items: { type: "string" } }, { type: "string", max_length: 1 }, { type: "discriminated_items" }]) assert.throws(() => load([numbers, typed("B", items)]), refused, JSON.stringify(items));
  assert.throws(() => load([texts, numbers], { ...values, items: { type: "string" } }), refused);
  assert.throws(() => load([texts, numbers], { ...values, items: { type: "discriminated_items", format: "x" } }), refused);
  assert.throws(() => load([texts, numbers], { name: "values", type: "discriminated_scalar", always_present: false }), refused);
});

test("a request takes no such elements", () => {
  const body = (items, branches) => envelope("POST", {
    execution_identity: "delegated_only",
    body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [{ name: "kind", type: "string", required: true }, { name: "values", type: "array", required: false, items }], discriminators: [{ path: "kind", ownership: "person_owned", branches }] },
    response: { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
  });
  const loaded = (document) => loadOperationContractJson(JSON.stringify(document), executorSettings.contract);
  const plain = (value) => ({ value, members: ["values"], required: [] });
  assert.ok(loaded(body({ type: "string" }, [plain("A"), plain("B")])));
  assert.throws(() => loaded(body({ type: "discriminated_items" }, [texts, numbers])), refused);
  assert.throws(() => loaded(body({ type: "string" }, [texts, numbers])), refused);
});

test("the published topology and source reads hold every filter operator to its own values", () => {
  const enums = (contract) => new Map([...JSON.stringify(contract).matchAll(/"enum_ref":(\d+)/gu)].map(([, id]) => [Number(id), corpusJson("enum", id, "enum.json")]));
  const held = {
    nothing: {}, boolean: { value: true }, number: { value: 2.5 }, text: { value: "a" }, emptyList: { values: [] },
    texts: { values: ["a", "b"] }, numbers: { values: [1, 2.5] }, ranges: { values: [[1, 2], [3, 4.5]] }, textRanges: { values: [["1", "2"]] },
  };
  const accepted = [
    [/^Is/u, ["nothing"]], [/^Bool/u, ["boolean"]], [/^String/u, ["texts", "emptyList"]],
    [/^Number(Not)?InRange$/u, ["ranges", "emptyList"]], [/^Number(Not)?In$/u, ["numbers", "emptyList"]], [/^Number(Greater|Less)/u, ["number"]],
  ];
  const source = (filter) => ({ id: "00000000-0000-4000-8000-000000000001", name: "s", type: "BusinessEvents", status: "Running", properties: { workspaceId: "00000000-0000-4000-8000-000000000002", itemId: "00000000-0000-4000-8000-000000000003", businessEventTypeIds: ["a"], filters: [filter] } });
  const reads = [
    ["297", source, (data) => data],
    ["301", (filter) => ({ sources: [source(filter)], destinations: [], streams: [], operators: [], compatibilityLevel: "1.1" }), (data) => data.sources[0]],
  ];
  for (const [id, reply, sourceOf] of reads) {
    const document = corpusJson("fabric", id, "operation-contract", "operation-contract.json");
    const contract = loadOperationContractJson(JSON.stringify(document), executorSettings.contract);
    const known = enums(document);
    const { branches } = document.response.variants.flatMap((variant) => variant.discriminators ?? []).find(({ path }) => path.endsWith("filters[].operatorType"));
    assert.ok(branches.length > 0, id);
    for (const { value: operatorType } of branches) {
      const kinds = accepted.filter(([pattern]) => pattern.test(operatorType));
      assert.equal(kinds.length, 1, `${id} ${operatorType}`);
      for (const [name, values] of Object.entries(held)) {
        const filter = { operatorType, key: "k", ...values };
        const result = project(contract, reply(filter), { enums: known });
        const label = `${id} ${operatorType} ${name}`;
        if (kinds[0][1].includes(name)) {
          assert.equal(result.outcome, "projected", `${label} ${JSON.stringify(result.diagnostic)}`);
          assert.deepEqual(JSON.parse(JSON.stringify(sourceOf(result.data).properties.filters)), [filter], label);
        } else assert.equal(result.code, "response_contract_violation", label);
      }
    }
  }
});
