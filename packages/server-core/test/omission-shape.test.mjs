import assert from "node:assert/strict";
import test from "node:test";
import { shapeViolations } from "../dist/src/sources/shape.js";
import { isOmittedEffect, isOmittedFrom, isOmittedValue } from "../dist/src/index.js";

const source = {
  operation: "fabric/1", collection: "/v1/workspaces", scope: "caller", records: "response:value[]", identity: "response:value[].id", name: "response:value[].displayName",
  match_on: ["response:value[].displayName"], paging: { by: "none" },
};
const kinds = {
  identity: { source },
  fixed_values: { source: { values: ["A", "B"] } },
  person: {},
  same_record: { source: { input: "body:name", record_member: "response:value[].id" } },
  option: {},
  gap: { gap: "no-list-in-corpus" },
  from_inputs: { source: { parts: ["path_parameters:workspaceId", "path_parameters:itemId"], separator: "/" } },
};
const runtime = { kind: "runtime", source: { handled_by: "offset-paging" } };
const member = (required, kind, extra = {}) => ({ member: "query_parameters:recursive", required, kind, basis: "rule:test", ...kinds[kind], ...extra });
const forms = {
  value: { value: true, basis: "rule:test", evidence: "the reference says the default is true" },
  from: { from: "path_parameters:groupId", basis: "rule:test", evidence: "the reference says it takes the group" },
  effect: { effect: "Every folder is listed, at any depth.", basis: "rule:test", evidence: "the reference describes the listing" },
  undocumented: { documented: false, basis: "rule:test" },
};
const valid = (value) => assert.deepEqual(shapeViolations(value, "member", 10), [], JSON.stringify(value));
const invalid = (value) => assert.notDeepEqual(shapeViolations(value, "member", 10), [], JSON.stringify(value));

test("every optional member that is not runtime must say what the service does when it is left out", () => {
  for (const kind of Object.keys(kinds)) {
    invalid(member(false, kind));
    assert.deepEqual(shapeViolations(member(false, kind), "member", 10), ["missing key if_omitted, required where required is false, at $"], kind);
    valid(member(false, kind, { if_omitted: forms.undocumented }));
  }
});

test("a required member and a runtime member carry no omission statement", () => {
  for (const kind of Object.keys(kinds)) {
    valid(member(true, kind));
    invalid(member(true, kind, { if_omitted: forms.value }));
  }
  valid(member(false, "option", runtime));
  invalid(member(false, "option", { ...runtime, if_omitted: forms.undocumented }));
  invalid(member(true, "option", { ...runtime, if_omitted: forms.undocumented }));
});

test("each of the four forms of an omission statement is accepted", () => {
  for (const form of Object.values(forms)) valid(member(false, "option", { if_omitted: form }));
  valid(member(false, "option", { if_omitted: { ...forms.value, value: { mode: "all", depth: null } } }));
  valid(member(false, "option", { if_omitted: { ...forms.value, value: null } }));
});

test("an omission statement is exactly one form, with its basis and evidence", () => {
  const omitted = (statement) => member(false, "option", { if_omitted: statement });
  invalid(omitted({ ...forms.value, from: forms.from.from }));
  invalid(omitted({ ...forms.value, effect: forms.effect.effect }));
  invalid(omitted({ ...forms.from, effect: forms.effect.effect }));
  invalid(omitted({ ...forms.undocumented, value: true }));
  invalid(omitted({ ...forms.undocumented, evidence: "none" }));
  invalid(omitted({ documented: true, basis: "rule:test" }));
  invalid(omitted({ documented: "false", basis: "rule:test" }));
  invalid(omitted({ documented: false }));
  invalid(omitted({ value: true, basis: "rule:test" }));
  invalid(omitted({ from: "path_parameters:groupId", evidence: "x" }));
  invalid(omitted({ ...forms.from, from: "groupId" }));
  invalid(omitted({ ...forms.effect, effect: " " }));
  invalid(omitted({ basis: "rule:test", evidence: "x" }));
  invalid(omitted(true));
});

test("an omission statement is told apart by its form", () => {
  assert.deepEqual(Object.values(forms).map((form) => [isOmittedValue(form), isOmittedFrom(form), isOmittedEffect(form)]), [[true, false, false], [false, true, false], [false, false, true], [false, false, false]]);
});
