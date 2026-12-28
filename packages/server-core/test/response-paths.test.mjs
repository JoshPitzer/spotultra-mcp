import assert from "node:assert/strict";
import test from "node:test";
import { executorSettings } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { projectOperationResponse } from "../dist/src/responses/index.js";

const secret = { kind: "credential", when: "always" };
const member = (name, sensitivity) => ({ name, type: "string", always_present: true, ...(sensitivity ? { sensitivity } : {}) });
const variant = (status, members) => ({ status, lifecycle: { kind: "terminal" }, root: { type: "object" }, members });
const document = (variants) => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Things_Create", method: "POST", path: "/v1/things", host: "api.fabric.microsoft.com",
  response: { variants },
});
const plain = (value) => JSON.parse(JSON.stringify(value));
const load = (value) => loadOperationContractJson(JSON.stringify(value), executorSettings.contract);

test("response path aggregation preserves first-seen selectable order", () => {
  const loaded = load(document([
    variant(200, [member("z"), member("zSecret", secret), member("common"), member("aSecret", secret)]),
    variant(201, [member("common"), member("b"), member("aSecret", secret), member("mSecret", secret)]),
  ]));
  assert.deepEqual(loaded.selectablePaths, ["response:z", "response:common", "response:b"]);
  assert.ok(Object.isFrozen(loaded.selectablePaths));
  assert.throws(() => loaded.selectablePaths.push("response:new"), TypeError);
  assert.deepEqual(loaded.responseVariants[0].selectablePaths, ["response:z", "response:common"]);
});

test("an object without described members is selectable whole and shown as it came, and a recursive or secret one is not", () => {
  const open = (name, extra = {}) => ({ name, type: "object", always_present: false, ...extra });
  const loaded = load(document([variant(200, [open("settings"), open("parent", { recursive: true }), open("config", { sensitivity: secret }), { name: "runs", type: "array", always_present: false, items: { type: "object", members: [member("id"), open("metrics")] } }])]));
  assert.deepEqual(loaded.selectablePaths, ["response:settings", "response:runs[].id", "response:runs[].metrics"]);
  const settings = { parameters: [{ name: "country", value: "IT" }], none: null };
  const body = { settings, parent: { id: "p" }, runs: [{ id: "1", metrics: { steps: [1, 2] } }] };
  const project = (select, maxBytes = 10000) => projectOperationResponse(loaded, body, { select, maxItems: 10, maxBytes }, { status: 200, limits: executorSettings.limits.projection });
  assert.deepEqual(plain(project([]).data), { settings, runs: [{ id: "1", metrics: { steps: [1, 2] } }] });
  assert.deepEqual(plain(project(["response:settings"]).data), { settings });
});

const openContract = load(document([{ ...variant(200, [member("id"), { name: "settings", type: "object", always_present: true }, { name: "runs", type: "array", always_present: false, items: { type: "object", members: [member("id"), { name: "metrics", type: "object", always_present: true }, { name: "parts", type: "array", always_present: false, items: { type: "object" } }] } }]) }]));
const projectOpen = (body, maxBytes = 10000) => projectOperationResponse(openContract, body, { select: [], maxItems: 100, maxBytes }, { status: 200, limits: executorSettings.limits.projection });

test("an open object that is missing or is not an object leaves the rest of the reply as it is, even where the contract says it is always there", () => {
  assert.deepEqual(plain(projectOpen({ id: "1" })), { outcome: "projected", data: { id: "1" }, truncated: [] });
  for (const settings of ["text", 7, false, null, ["a"], {}]) assert.deepEqual(plain(projectOpen({ id: "1", settings }).data), { id: "1", settings });
  assert.deepEqual(plain(projectOpen({ id: "1", settings: {}, runs: [{ id: "r" }, { id: "s", metrics: "none", parts: ["x", { y: 1 }] }] }).data), { id: "1", settings: {}, runs: [{ id: "r" }, { id: "s", metrics: "none", parts: ["x", { y: 1 }] }] });
  assert.equal(projectOpen({ settings: {} }).outcome, "refused");
});

test("open objects that do not fit are left out, the largest first, and named; every declared value stays", () => {
  const large = { text: "x".repeat(2000) };
  const small = { text: "y".repeat(40) };
  assert.deepEqual(plain(projectOpen({ id: "1", settings: large }, 1000)), { outcome: "projected", data: { id: "1" }, truncated: ["response:settings"] });
  assert.deepEqual(plain(projectOpen({ id: "1", settings: small, runs: [{ id: "a", metrics: large }, { id: "b", metrics: small }] }, 1000)), { outcome: "projected", data: { id: "1", settings: small, runs: [{ id: "a" }, { id: "b", metrics: small }] }, truncated: ["response:runs[].metrics"] });
  assert.deepEqual(plain(projectOpen({ id: "1", settings: {}, runs: [{ id: "a", metrics: {}, parts: [small, large] }] }, 1000).data.runs[0].parts), [small, null]);
  const many = Array.from({ length: 20 }, (_, index) => ({ id: String(index), metrics: { text: "z".repeat(100 + index) } }));
  const fitted = plain(projectOpen({ id: "1", settings: {}, runs: many }, 1500));
  assert.equal(fitted.data.runs.length, many.length);
  const kept = fitted.data.runs.filter((run) => run.metrics !== undefined).map((run) => run.id);
  assert.ok(kept.length > 0 && kept.length < many.length);
  assert.deepEqual(kept, many.slice(0, kept.length).map((run) => run.id));
  assert.ok(Buffer.byteLength(JSON.stringify(fitted)) <= 1500);
  const crowded = Array.from({ length: 100 }, (_, index) => ({ id: "i".repeat(50) + index, metrics: small }));
  const cut = plain(projectOpen({ id: "1", settings: {}, runs: crowded }, 1500));
  assert.ok(cut.data.runs.length > 0 && cut.data.runs.length < crowded.length);
  assert.ok(cut.truncated.includes("response:runs") && cut.truncated.includes("response:runs[].metrics"));
  assert.equal(projectOpen({ id: "1".repeat(3000), settings: large }, 1000).code, "projection_too_large");
});

test("names by opening are taken only beside a binary body, with unique openings and safe names", () => {
  const binary = (names) => document([{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "binary" }, names_by_opening: names }]);
  const names = [{ opening: "<", filename: "report.rdl" }, { opening: "PK", filename: "report.pbix" }];
  assert.deepEqual(plain(load(binary(names)).responseVariants[0].namesByOpening), names);
  assert.ok(load(binary([{ opening: "<Report", filename: "a.b" }, names[0]])));
  for (const wrong of [[], [names[0], names[0]], [{ opening: "", filename: "a.b" }], [{ opening: "<", filename: "../a" }], [{ opening: " <", filename: "a.b" }], [{ opening: "\r\n<", filename: "a.b" }], [{ opening: "\u00ef\u00bb\u00bf<", filename: "a.b" }], [{ opening: "\u20ac", filename: "a.b" }], [names[0], { opening: "<Report", filename: "a.b" }], [{ ...names[0], extra: 1 }]]) assert.throws(() => load(binary(wrong)), { message: "Operation contract is invalid" }, JSON.stringify(wrong));
  assert.throws(() => load(document([{ ...variant(200, [member("id")]), names_by_opening: names }])), { message: "Operation contract is invalid" });
});

test("a file is text only where the contract states it, and only true states it", () => {
  const file = (stated) => document([{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "binary" }, private_artifact_output: { maximum_bytes: 1024, allowed_media_types: ["application/octet-stream"], logical_filename: "log.txt", ...stated } }]);
  const stated = (value) => load(file(value)).responseVariants[0].privateArtifactOutput.text;
  assert.deepEqual([stated({ text: true }), stated({})], [true, undefined]);
  for (const text of [false, "true", null]) assert.throws(() => load(file({ text })), { message: "Operation contract is invalid" }, String(text));
});

test("empty aggregate selectable paths stay frozen", () => {
  const loaded = load(document([{ status: 204, lifecycle: { kind: "terminal" } }]));
  assert.deepEqual(loaded.selectablePaths, []);
  assert.ok(Object.isFrozen(loaded.selectablePaths));
});

test("request descriptor errors precede response descriptor errors", () => {
  const value = document([variant(200, [member("responseDuplicate"), member("responseDuplicate")])]);
  value.query_parameters = { members: [
    { name: "requestDuplicate", type: "string", required: false },
    { name: "requestDuplicate", type: "string", required: false },
  ] };
  assert.throws(() => load(value), { message: "Operation contract is invalid", path: "requestDuplicate" });
});

test("response descriptor errors precede later request control errors", () => {
  const value = document([variant(200, [member("responseDuplicate"), member("responseDuplicate")])]);
  value.body = { required: true, root: { type: "object" }, additional_properties_allowed: false,
    members: [{ name: "name", type: "string", required: true }], required_wrappers: "invalid" };
  assert.throws(() => load(value), { message: "Operation contract is invalid", path: "responseDuplicate" });
  value.response.variants = [variant(200, [member("id")])];
  assert.throws(() => load(value), { message: "Operation contract is invalid" });
});
