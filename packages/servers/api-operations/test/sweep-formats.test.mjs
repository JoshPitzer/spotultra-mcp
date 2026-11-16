import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { answered, descriptorFor } from "./support/driver.mjs";
import { contractOf, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

const fits = JSON.parse(readFileSync(new URL("../config/planning/formats.json", import.meta.url), "utf8")).fits;

function returned(operation, address) {
  const segments = address.slice("response:".length).split(".");
  for (const variant of contractOf(operation).response.variants) {
    let members = variant.members ?? [];
    let found;
    for (let at = 0; at < segments.length && members !== undefined; ) {
      const hit = [...Array(segments.length - at).keys()].map((extra) => segments.slice(at, at + extra + 1).join(".")).map((name) => ({ name, member: members.find((candidate) => candidate.name === name.replace(/\[\]$/u, "")) })).find((entry) => entry.member !== undefined);
      if (hit === undefined) { found = undefined; break; }
      found = hit.member;
      at += hit.name.split(".").length;
      members = hit.name.endsWith("[]") ? found.items?.members : found.members;
    }
    if (found !== undefined) return found;
  }
  return undefined;
}

const forms = new Map();
const formOf = async (api, id) => { if (!forms.has(id)) forms.set(id, await operationHandlers.operation_form(api, { id })); return forms.get(id); };

async function differing(api) {
  const found = [];
  for (const id of liveOperations) {
    for (const member of valueSourceOf(id).members) {
      if (member.kind !== "identity" || member.source?.operation === undefined) continue;
      const receiving = descriptorFor(await formOf(api, id), member.member)?.descriptor;
      const handed = returned(member.source.operation, member.source.identity);
      if (receiving?.format === undefined || handed?.format === undefined || receiving.format === handed.format) continue;
      found.push({ id, member, from: handed.format, to: receiving.format });
    }
  }
  return found;
}

function patched(body, source, value) {
  const copy = structuredClone(body);
  const path = source.identity.slice("response:".length).split(".");
  const walk = (node, at) => {
    const segment = path[at];
    const many = segment.endsWith("[]");
    const name = many ? segment.slice(0, -2) : segment;
    if (at === path.length - 1) { node[name] = value; return; }
    for (const next of many ? node[name] ?? [] : [node[name]]) if (next !== undefined && next !== null) walk(next, at + 1);
  };
  walk(copy, 0);
  return copy;
}

test("a value handed from a list into an input of another format is converted when it has one lossless reading, shown in the confirmation, and stops the run when it has none; for every such pair in the corpus", async (t) => {
  const state = { value: undefined, source: undefined };
  const calls = [];
  const plain = fakeService();
  const api = await corpusRuntime(t, fakeService(calls, { answer: (call, route) => undefined }));
  const pairs = await differing(api);
  const convertible = pairs.filter((pair) => fits.some((fit) => fit.from === pair.from && fit.to === pair.to));
  t.diagnostic(JSON.stringify({ differing: pairs.length, convertible: convertible.map((pair) => `${pair.id} ${pair.member.member}`), other: [...new Set(pairs.filter((pair) => !convertible.includes(pair)).map((pair) => `${pair.from}->${pair.to}`))] }));
  assert.ok(convertible.length >= 6, `${convertible.length} inputs take a value of a format that converts`);
  assert.deepEqual(pairs.filter((pair) => !convertible.includes(pair)).map((pair) => `${pair.id} ${pair.member.member} ${pair.from}->${pair.to}`), [], "every pair of differing declared formats has a conversion rule or is listed here");
  for (const pair of convertible) {
    const source = pair.member.source;
    const service = fakeService(calls);
    const runtime = await corpusRuntime(t, async (url, init) => {
      const reply = await service(url, init);
      const call = calls.at(-1);
      if (call.id !== source.operation || init.method !== "GET" || state.value === undefined) return reply;
      return json(patched(await reply.json(), source, state.value), reply.status);
    });
    const ref = `g1/${pair.member.member}`;
    let made = await answered(runtime, [pair.id], { preset: { [ref]: { from: "person", said: "every one of them", set: "all" } } });
    if (!made.plan.runnable) made = await answered(runtime, [pair.id], { set: false, preset: { [ref]: { from: "person", said: "the one of 2026-03-04", id: "2026-03-04" } } });
    assert.equal(made.plan.runnable, true, `${pair.id}: ${JSON.stringify([made.plan.questions, made.plan.blocked]).slice(0, 400)}`);
    const whole = made.answers[ref].set !== undefined;
    state.value = "2026-03-04T00:00:00Z";
    calls.length = 0;
    const pending = await operationHandlers.operation_run(runtime, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
    const read = contractOf(pair.id).method === "GET";
    assert.equal(pending.status, read ? "completed" : "needs_confirmation", `${pair.id}: ${JSON.stringify(pending.stop)}`);
    assert.ok(pending.notes.some((note) => /a date and time.*takes a date.*"2026-03-04" is sent/u.test(note)), `${pair.id}: ${JSON.stringify(pending.notes)}`);
    if (!read) assert.ok(pending.confirmation.converted.some((entry) => entry.ref === ref && entry.read === "2026-03-04T00:00:00Z" && entry.sent === "2026-03-04"), `${pair.id}: ${JSON.stringify(pending.confirmation.converted)}`);
    const done = read ? pending : await operationHandlers.operation_run(runtime, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
    const sent = calls.filter((call) => call.id === pair.id);
    assert.ok(sent.length > 0 && sent.every((call) => decodeURIComponent(call.path).includes("2026-03-04") && !decodeURIComponent(call.path).includes("T00")), `${pair.id}: ${done.status} ${sent.map((call) => call.path).join(" ")}`);
    state.value = "2026-03-04T10:30:00Z";
    const stopped = await operationHandlers.operation_run(runtime, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
    if (whole) {
      assert.equal(stopped.stop?.reason, "format_misfit", `${pair.id}: ${JSON.stringify(stopped.stop)}`);
      assert.match(stopped.stop.detail, /is a date and time, and the input .* takes a date/u);
    } else assert.equal(stopped.status, "needs_answer", `${pair.id}: a stated day matches no record that holds a time of day`);
    state.value = "2026-03-04T00:00:00.000Z";
    const stated = { ...made.answers, [ref]: { from: "person", said: "the one of 2026-03-04", id: "2026-03-04" } };
    const one = await operationHandlers.operation_plan(runtime, { goal: made.goal, answers: stated });
    assert.equal(one.runnable, true, `${pair.id}: a stated date is taken: ${JSON.stringify(one.questions).slice(0, 300)}`);
    const single = await operationHandlers.operation_run(runtime, { plan_sha256: one.plan_sha256, goal: made.goal, answers: stated }, signal);
    assert.ok(["needs_confirmation", "completed"].includes(single.status), `${pair.id}: ${JSON.stringify(single).slice(0, 900)}`);
    if (single.status === "completed") assert.ok(calls.filter((call) => call.id === pair.id).at(-1).path.endsWith("2026-03-04") || decodeURIComponent(calls.filter((call) => call.id === pair.id).at(-1).path).includes("2026-03-04"), pair.id);
    state.value = undefined;
  }
});
