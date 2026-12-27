import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { executorSettings } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { projectOperationResponse } from "../dist/src/responses/project.js";

const limits = executorSettings.limits.projection;
const checks = JSON.parse(readFileSync(new URL("../config/contracts/codes.json", import.meta.url), "utf8")).checks;
const refused = (error) => error.message === "Operation contract is invalid";
const refusedBy = (check) => (error) => refused(error) && error.reason === checks[check];
const branch = (value, branchMembers = []) => ({ value, members: branchMembers, required: [] });
const text = (name) => ({ name, type: "string", always_present: false });
const envelope = (operation, method, extra) => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: "1", operation, method,
  path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either", ...extra,
});
const shaped = (memberList, discriminators) => loadOperationContractJson(JSON.stringify(envelope("Things_Get", "GET", {
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: memberList, discriminators }] },
})), executorSettings.contract);
const projectWith = (contract, raw, runtime = {}) => projectOperationResponse(contract, raw, { select: [] }, { limits, status: 200, ...runtime });

const members = [{ name: "type", type: "string", always_present: true }, text("properties.mode"), text("properties.format")];
const formats = [branch("Avro"), branch("Json")];
const scoped = [
  { path: "type", ownership: "derived", branches: [branch("Lake", ["properties.format"]), branch("House", ["properties.mode"])] },
  { path: "properties.mode", ownership: "derived", scope: { path: "type", values: ["House"] }, branches: [branch("Processed", ["properties.format"]), branch("Direct")] },
  { path: "properties.format", ownership: "derived", scope: { path: "type", values: ["Lake"] }, branches: formats },
  { path: "properties.format", ownership: "derived", scope: { path: "properties.mode", values: ["Processed"] }, branches: formats },
];
const load = (discriminators) => shaped(members, discriminators);

test("a response may declare a discriminator path more than once when each declaration has its own scope", () => {
  const contract = load(scoped);
  assert.equal(contract.responseVariants[0].discriminators.filter((entry) => entry.path === "properties.format").length, 2);
});

test("a repeated response discriminator path is refused without a scope or with a scope already declared for it, and a scope may not name its own path", () => {
  assert.throws(() => load([...scoped, { path: "properties.format", ownership: "derived", branches: formats }]), refusedBy("discriminator_path_repeated"));
  assert.throws(() => load([...scoped, { ...scoped[3] }]), refusedBy("discriminator_path_repeated"));
  assert.throws(() => load([...scoped, { path: "properties.format", ownership: "derived", scope: { path: "properties.format", values: ["Avro"] }, branches: formats }]), refusedBy("discriminator_scope_own_path"));
});

test("repeated declarations of a path whose scopes share a value are refused", () => {
  assert.throws(() => load([
    scoped[0],
    { path: "properties.format", ownership: "derived", scope: { path: "type", values: ["Lake", "House"] }, branches: formats },
    { path: "properties.format", ownership: "derived", scope: { path: "type", values: ["House"] }, branches: formats },
  ]), refusedBy("discriminator_path_repeated"));
});

test("repeated declarations whose scopes name different paths must declare the same branches", () => {
  const declarations = (second) => shaped(["kind", "mode", "q", "sel", "m"].map(text), [
    { path: "kind", ownership: "derived", branches: [branch("K", ["mode", "q", "sel"])] },
    { path: "mode", ownership: "derived", scope: { path: "kind", values: ["K"] }, branches: [branch("M", ["sel"])] },
    { path: "q", ownership: "derived", scope: { path: "kind", values: ["K"] }, branches: [branch("Q", ["sel"])] },
    { path: "sel", ownership: "derived", scope: { path: "mode", values: ["M"] }, branches: [branch("S1"), branch("S2", ["m"])] },
    { path: "sel", ownership: "derived", scope: { path: "q", values: ["Q"] }, branches: second },
  ]);
  assert.throws(() => declarations([branch("S1", ["m"]), branch("S2")]), refusedBy("discriminator_path_repeated"));
  assert.throws(() => declarations([branch("S2", ["m"])]), refusedBy("discriminator_path_repeated"));
  const same = declarations([branch("S2", ["m"]), branch("S1")]);
  assert.equal(projectWith(same, { kind: "K", mode: "M", q: "Q", sel: "S2", m: "v" }).outcome, "projected");
  assert.equal(projectWith(same, { kind: "K", mode: "M", q: "Q", sel: "S1", m: "v" }).code, "response_contract_violation");
});

test("two declarations of one path may not both type the same discriminated member", () => {
  const typed = (value, type) => ({ value, members: ["val"], required: [], member_types: [{ path: "val", type }] });
  const declarations = (repeat) => shaped([text("kind"), text("mode"), text("q"), text("sel"), { name: "val", type: "discriminated_scalar", always_present: false }], [
    { path: "kind", ownership: "derived", branches: [branch("K", ["mode", "q", "sel"])] },
    { path: "mode", ownership: "derived", scope: { path: "kind", values: ["K"] }, branches: [branch("M", ["sel"])] },
    { path: "q", ownership: "derived", scope: { path: "kind", values: ["K"] }, branches: [branch("Q", ["sel"])] },
    { path: "sel", ownership: "derived", scope: { path: "mode", values: ["M"] }, branches: [typed("T", "string"), typed("B", "boolean")] },
    ...(repeat ? [{ path: "sel", ownership: "derived", scope: { path: "q", values: ["Q"] }, branches: [typed("T", "string"), typed("B", "boolean")] }] : []),
  ]);
  assert.equal(projectWith(declarations(false), { kind: "K", mode: "M", q: "Q", sel: "T", val: "x" }).outcome, "projected");
  assert.throws(() => declarations(true), refused);
});

test("a request may not declare a discriminator path more than once, even under distinct scopes", () => {
  const request = (discriminators) => loadOperationContractJson(JSON.stringify(envelope("Things_Create", "POST", {
    execution_identity: "delegated_only",
    body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [
      { name: "kind", type: "string", required: true }, { name: "mode", type: "string", required: false }, { name: "extra", type: "string", required: false },
    ], discriminators },
    response: { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
  })), executorSettings.contract);
  const kind = { path: "kind", ownership: "person_owned", branches: [branch("A", ["mode"]), branch("B", ["mode"])] };
  const mode = (value) => ({ path: "mode", ownership: "person_owned", scope: { path: "kind", values: [value] }, branches: [branch("On", ["extra"]), branch("Off")] });
  assert.equal(request([kind, mode("A")]).requestDiscriminators.length, 2);
  assert.throws(() => request([kind, mode("A"), mode("B")]), refusedBy("discriminator_path_repeated"));
});

test("a discriminator loads with more branches than the former limit of 32", () => {
  const many = Array.from({ length: 40 }, (_, index) => branch(`Kind${index}`));
  assert.equal(load([{ path: "type", ownership: "derived", branches: many }]).responseVariants[0].discriminators[0].branches.length, 40);
});

test("a response is checked against whichever declaration of a repeated path applies", () => {
  const contract = load(scoped);
  for (const raw of [
    { type: "Lake", properties: { format: "Json" } },
    { type: "House", properties: { mode: "Processed", format: "Avro" } },
    { type: "House", properties: { mode: "Direct" } },
  ]) assert.equal(projectWith(contract, raw).outcome, "projected", JSON.stringify(raw));
  for (const raw of [
    { type: "House", properties: { mode: "Direct", format: "Avro" } },
    { type: "Lake", properties: { format: "Xml" } },
    { type: "Lake", properties: { mode: "Processed", format: "Avro" } },
    { type: "House", properties: { mode: "Processed", format: "Xml" } },
  ]) assert.equal(projectWith(contract, raw).code, "response_contract_violation", JSON.stringify(raw));
});

test("a member listed by a declaration that does not apply is accepted when an applying declaration of its path holds it", () => {
  const contract = shaped([...members, text("properties.extra")], [
    { path: "type", ownership: "derived", branches: [branch("Lake", ["properties.format"]), branch("House", ["properties.mode"])] },
    { path: "properties.mode", ownership: "derived", scope: { path: "type", values: ["House"] }, branches: [branch("Processed", ["properties.format"]), branch("Direct")] },
    { path: "properties.format", ownership: "derived", scope: { path: "type", values: ["Lake"] }, branches: [branch("Avro", ["properties.extra"]), branch("Json")] },
    { path: "properties.format", ownership: "derived", scope: { path: "properties.mode", values: ["Processed"] }, branches: [branch("Avro", ["properties.extra"]), branch("Json")] },
  ]);
  assert.equal(projectWith(contract, { type: "Lake", properties: { format: "Avro", extra: "x" } }).outcome, "projected");
  assert.equal(projectWith(contract, { type: "House", properties: { mode: "Processed", format: "Avro", extra: "x" } }).outcome, "projected");
  assert.equal(projectWith(contract, { type: "House", properties: { mode: "Processed", format: "Json", extra: "x" } }).code, "response_contract_violation");
  assert.equal(projectWith(contract, { type: "House", properties: { mode: "Direct", extra: "x" } }).code, "response_contract_violation");
});

test("a declaration that does not apply is governed by every applying declaration at its nearest enclosing level, in either order", () => {
  const repeated = [
    { path: "p", ownership: "derived", scope: { path: "q", values: ["Q1"] }, branches: [branch("P1", ["d"]), branch("P2")] },
    { path: "p", ownership: "derived", scope: { path: "r", values: ["R1"] }, branches: [branch("P1", ["d"]), branch("P2")] },
  ];
  for (const order of [repeated, [...repeated].reverse()]) {
    const contract = shaped(["kind", "q", "r", "p", "d", "m"].map(text), [
      { path: "kind", ownership: "derived", branches: [branch("K", ["q", "r", "p", "m"])] },
      { path: "q", ownership: "derived", scope: { path: "kind", values: ["K"] }, branches: [branch("Q1", ["p"]), branch("Q2")] },
      { path: "r", ownership: "derived", scope: { path: "kind", values: ["K"] }, branches: [branch("R1", ["p"]), branch("R3", ["m"])] },
      ...order,
      { path: "d", ownership: "derived", scope: { path: "p", values: ["P1"] }, branches: [branch("D1", ["m"]), branch("D2")] },
    ]);
    assert.equal(projectWith(contract, { kind: "K", q: "Q2", r: "R3", m: "x" }).outcome, "projected");
  }
});

test("a scope applies only through an applying earlier declaration that has a branch for the value read", () => {
  const contract = shaped([text("q"), { name: "p", type: "string", always_present: false, enum_ref: 1 }, text("n"), text("w")], [
    { path: "q", ownership: "derived", branches: [branch("a", ["p"]), branch("b", ["p"])] },
    { path: "p", ownership: "derived", scope: { path: "q", values: ["a"] }, branches: [branch("x")] },
    { path: "p", ownership: "derived", scope: { path: "q", values: ["b"] }, branches: [branch("x"), branch("y")] },
    { path: "n", ownership: "derived", scope: { path: "p", values: ["y"] }, branches: [branch("z", ["w"])] },
  ]);
  const enums = new Map([[1, { values: ["x", "y"], closed: false }]]);
  assert.equal(projectWith(contract, { q: "b", p: "y", n: "z", w: "v" }, { enums }).outcome, "projected");
  assert.equal(projectWith(contract, { q: "a", p: "y", n: "z", w: "v" }, { enums }).code, "response_contract_violation");
});

test("a chain of nested declarations that returns to an earlier path ends and the response is checked", () => {
  const contract = shaped([text("p0"), text("p1"), text("p2")], [
    { path: "p0", ownership: "derived", branches: [branch("v", ["p1"])] },
    { path: "p1", ownership: "derived", scope: { path: "p0", values: ["v"] }, branches: [branch("x", ["p2"])] },
    { path: "p2", ownership: "derived", scope: { path: "p1", values: ["x"] }, branches: [branch("y", ["p1"])] },
    { path: "p1", ownership: "derived", scope: { path: "p2", values: ["y"] }, branches: [branch("x", ["p2"])] },
  ]);
  assert.equal(projectWith(contract, { p0: "v", p1: "x", p2: "y" }).outcome, "projected");
});

test("a discriminated response list longer than the former 4096 work units is checked and projected whole", () => {
  const listed = shaped([
    { name: "value", type: "array", always_present: true, items: { type: "object", members: [{ name: "type", type: "string", always_present: true }, text("extra")] } },
  ], [{ path: "value[].type", ownership: "derived", branches: [branch("Lake", ["value[].extra"]), branch("House")] }]);
  const value = Array.from({ length: 5000 }, (_, index) => index % 2 ? { type: "House" } : { type: "Lake", extra: String(index) });
  const whole = projectWith(listed, { value });
  assert.equal(whole.outcome, "projected");
  assert.equal(whole.data.value.length, value.length);
  assert.equal(projectWith(listed, { value: [...value, { type: "House", extra: "x" }] }).code, "response_contract_violation");
});
