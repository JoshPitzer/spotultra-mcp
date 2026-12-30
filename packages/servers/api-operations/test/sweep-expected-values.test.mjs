import assert from "node:assert/strict";
import test from "node:test";
import { fieldTree, requestMember, requestsConfig } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, corpusSweep, json, signal } from "./support/corpus.mjs";
import { liveOperations } from "./support/generate.mjs";
import { expandedForm } from "./support/form-replies.mjs";

const { codes, bounds } = requestsConfig.violations;
const guarded = (descriptor) => descriptor.credential_input !== undefined || descriptor.sensitivity !== undefined;
const scalar = ["string", "integer", "number", "boolean"];
const marker = "no-such-value";

function wrongValues(descriptor, path = "") {
  const { type } = descriptor;
  const found = [];
  if (!type.endsWith("_scalar") && type !== "binary") found.push({ value: type === "boolean" || type === "object" ? marker : true, path, code: codes.wrong_type, expected: type });
  if (scalar.includes(type) && descriptor.permitted_values !== undefined && descriptor.values_closed !== false && type === "string") found.push({ value: marker, path, code: codes.value_not_permitted, list: descriptor.permitted_values });
  if (descriptor.maximum !== undefined) found.push({ value: descriptor.maximum + 1, path, code: codes.constraint_violated, bound: bounds.maximum, expected: descriptor.maximum });
  if (descriptor.minimum !== undefined) found.push({ value: descriptor.minimum - 1, path, code: codes.constraint_violated, bound: bounds.minimum, expected: descriptor.minimum });
  if (type === "string" && descriptor.max_length !== undefined && descriptor.max_length < 5000) found.push({ value: "a".repeat(descriptor.max_length + 1), path, code: codes.constraint_violated, bound: bounds.max_length, expected: descriptor.max_length });
  if (type === "string" && ["uuid", "date-time"].includes(descriptor.format)) found.push({ value: marker, path, code: codes.constraint_violated, bound: bounds.format, expected: descriptor.format });
  if (type === "array" && descriptor.items !== undefined) for (const inner of wrongValues(descriptor.items, `${path}[0]`)) found.push({ ...inner, value: [inner.value] });
  if (type === "object" && descriptor.members?.length) {
    found.push({ value: { [marker]: 1 }, path: `${path}.${marker}`, code: codes.unknown_member, list: fieldTree(descriptor.members.map((member) => member.name)) });
    for (const member of descriptor.members) if (!guarded(member) && !member.recursive) for (const inner of wrongValues(member, `${path}.${member.name}`)) found.push({ ...inner, value: { [member.name]: inner.value } });
  }
  return found;
}

test("every input of every operation of the corpus: operation_call and the planner say what a refused input takes, for each kind of violation, nested ones included, and nothing is sent", corpusSweep, async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, async (url) => { calls.push(String(url)); return json({}, 404); });
  const counts = { operations: 0, unknown: 0, guarded: 0 };
  let largest = 0;
  for (const id of liveOperations) {
    const form = expandedForm(await operationHandlers.operation_form(runtime, { id }));
    const open = form.slots.filter((slot) => slot.server_owned !== true);
    const planning = await runtime.planning.form(id);
    const call = (input) => operationHandlers.operation_call(runtime, { id, input }, signal);
    counts.operations += 1;
    const unknown = await call({ [`query:${marker}`]: marker, [`body:${marker}`]: marker });
    const lists = unknown.violations.filter((violation) => violation.code === codes.unknown_member);
    assert.equal(lists.length, 2, id);
    if (open.length > 0) for (const { expected_list: list } of lists) assert.deepEqual(unknown.expected_lists[list], fieldTree(open.map((slot) => slot.key)), id);
    largest = Math.max(largest, JSON.stringify(unknown.expected_lists ?? {}).length);
    counts.unknown += 1;
    for (const slot of open) {
      if (slot.key === "body:$root") continue;
      if (guarded(slot.descriptor)) {
        const { violations = [] } = await call({ [slot.key]: 5 });
        for (const violation of violations.filter((entry) => entry.key === slot.key)) assert.deepEqual([violation.expected, violation.expected_list], [undefined, undefined], `${id} ${slot.key}`);
        counts.guarded += 1;
        continue;
      }
      for (const { value, path, code, bound, expected, list } of wrongValues(slot.descriptor)) {
        const reply = await call({ [slot.key]: value });
        const at = slot.key.slice(slot.key.indexOf(":") + 1) + path;
        const found = (reply.violations ?? []).find((violation) => violation.path === at && violation.code === code && violation.bound === bound);
        assert.ok(found !== undefined, `${id} ${at} ${code}: ${JSON.stringify(reply)}`);
        if (list === undefined) assert.deepEqual(found.expected, expected, `${id} ${at} ${code}`);
        else assert.deepEqual(reply.expected_lists[found.expected_list], list, `${id} ${at} ${code}`);
        const planned = planning.violations(requestMember(slot.key), value).find((violation) => violation.at === (path.length ? path : undefined) && violation.code === code && violation.bound === bound);
        const shown = list === undefined ? String(expected) : code === codes.unknown_member ? undefined : list.map(String).join(", ");
        assert.ok(planned?.expected !== undefined && (shown === undefined || planned.expected === shown), `${id} ${at} ${code}: the planner says ${planned?.expected}`);
        counts[bound ?? code] = (counts[bound ?? code] ?? 0) + 1;
      }
    }
  }
  assert.equal(calls.length, 0);
  t.diagnostic(JSON.stringify({ ...counts, largest }));
  for (const kind of [codes.wrong_type, codes.value_not_permitted, codes.unknown_member, bounds.format, bounds.minimum, bounds.maximum, bounds.max_length]) assert.ok(counts[kind] >= 50, JSON.stringify(counts));
});
