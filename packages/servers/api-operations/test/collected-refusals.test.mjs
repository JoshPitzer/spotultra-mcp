import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sharedRuntime } from "./support/corpus.mjs";
import { guid, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { rowsOf } from "./support/plan-groups.mjs";

const plan = async (id, answers) => operationHandlers.operation_plan(await sharedRuntime(), { goal: { operations: [].concat(id) }, answers }).then((reply) => ({ reply }), (error) => ({ error }));
const askedIn = (reply) => rowsOf(reply.questions).map((question) => question.ref);
const refusedRefs = (message) => [...message.matchAll(/(?:^| )(g\d+\/[^ ,]+): /gu)].map((match) => match[1]);
const wrongFor = (member) => member.kind === "identity" ? { match: { "no such member": "x" } } : { same_as: "g9/none" };

test("two wrong answers are refused together, with every question that is still open and nothing of the rest, for every operation", async (t) => {
  const seen = { pairs: 0, questions: 0 };
  for (const id of liveOperations) {
    const { reply } = await plan(id, {});
    const open = new Map(valueSourceOf(id).members.filter((member) => ["identity", "person", "option"].includes(member.kind) && !member.member.includes("[]")).map((member) => [`g1/${member.member}`, member]));
    const refs = [...askedIn(reply), ...rowsOf(reply.optional).map((row) => row.ref)].filter((ref) => open.has(ref));
    const wrong = [];
    for (const ref of refs) {
      const { error } = await plan(id, { [ref]: wrongFor(open.get(ref)) });
      if (error?.code === "answers_refused" && refusedRefs(error.message).join() === ref) wrong.push(ref);
      if (wrong.length === 2) break;
    }
    if (wrong.length < 2) continue;
    const { error } = await plan(id, Object.fromEntries(wrong.map((ref) => [ref, wrongFor(open.get(ref))])));
    assert.equal(error?.code, "answers_refused", id);
    assert.deepEqual(refusedRefs(error.message).sort(), [...wrong].sort(), `${id}: ${error.message}`);
    const still = askedIn(error.details.reply);
    assert.deepEqual(askedIn(reply).filter((ref) => !wrong.includes(ref) && !ref.includes("/required:") && !still.includes(ref)), [], id);
    assert.ok(!still.some((ref) => wrong.includes(ref)), id);
    assert.deepEqual(Object.keys(error.details.reply).filter((key) => !["questions", "forms", "values", "operators"].includes(key)), [], id);
    seen.pairs += 1;
    seen.questions += still.length;
  }
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.pairs > 700 && seen.questions > 300, JSON.stringify(seen));
});

test("a refusal that only follows from another refused answer is left out, and an answer that was fine is not mentioned", async () => {
  const workspace = "g1/path_parameters:workspaceId";
  const fine = { "g1/body:displayName": { value: "Fine" } };
  const { error } = await plan(["fabric/411", "fabric/411"], { ...fine, [workspace]: { each: [] }, "g2/path_parameters:workspaceId": { same_as: workspace }, "g2/body:displayName": { value: "not a name" } });
  assert.deepEqual(refusedRefs(error.message), [workspace, "g2/body:displayName"], error.message);
  assert.equal(error.message.includes("Fine"), false);
});

test("mistakes of every kind come in one reply: a wrong form, a wrong value, elements of a list, an unknown ref and both sides of a choice", async () => {
  const { error } = await plan("fabric/581", {
    "g1/path_parameters:workspaceId": { id: "" }, "g1/body:creationPayload.oneLakeTables": { value: [1, "https://a.test/x", 2] }, "g1/body:nope": { value: 1 },
    "g1/body:definition.parts": { each: [{ path: "a.json", payload: "e30=", other: 1 }] },
  });
  assert.deepEqual(refusedRefs(error.message).sort(), ["g1/body:creationPayload", "g1/body:creationPayload.oneLakeTables", "g1/body:definition.parts", "g1/body:nope", "g1/path_parameters:workspaceId"], error.message);
  for (const place of ["at [0]: ", "at [2]: "]) assert.ok(error.message.includes(place), error.message);
  assert.ok(askedIn(error.details.reply).includes("g1/body:displayName"));
  assert.ok(rowsOf(error.details.reply.valid_refs).some((row) => row.ref === "g1/body:description"));
  const both = await plan("fabric/411", { "g1/path_parameters:workspaceId": { id: guid(1) }, "g1/body:displayName": { value: "a b" }, "g1/body:creationPayload.enableSchemas": { value: true }, "g1/body:definition.parts": { each: [{ path: "lakehouse.metadata.json", payload: "e30=" }] } });
  assert.ok(both.error.message.includes("more than one branch") && refusedRefs(both.error.message).includes("g1/body:displayName"), both.error.message);
});

test("what is wrong with several requests of one goal is found in one plan", async () => {
  const { error } = await plan(["fabric/107", "fabric/411"], { "g1/body:displayName": { value: 5 }, "g2/path_parameters:workspaceId": { id: guid(1) }, "g2/body:displayName": { value: "a b" } });
  assert.deepEqual(refusedRefs(error.message), ["g1/body:displayName", "g2/body:displayName"], error.message);
});

test("nothing is asked about an answer that was refused, or about the group or choice it stands in, for every operation", async (t) => {
  const seen = { answers: 0, refused: 0 };
  for (const id of liveOperations) {
    const form = await (await sharedRuntime()).planning.form(id);
    for (const member of valueSourceOf(id).members.filter((entry) => ["person", "option"].includes(entry.kind) && !entry.member.includes("[]"))) {
      const ref = `g1/${member.member}`;
      const good = await plan(id, { [ref]: { value: form.standIn(member.member) ?? "x" } });
      if (good.reply === undefined) continue;
      const { error } = await plan(id, { [ref]: { text: "New" } });
      seen.answers += 1;
      if (error?.code !== "answers_refused" || refusedRefs(error.message).join() !== ref) continue;
      seen.refused += 1;
      const extra = askedIn(error.details.reply).filter((asked) => !askedIn(good.reply).includes(asked));
      assert.deepEqual(extra, [], `${id} ${ref}: ${error.message}`);
    }
  }
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.refused > 800, JSON.stringify(seen));
});

test("a wrong branch for two choices at one place is asked about once", async () => {
  const { reply } = await plan("fabric/69", { "g1/choice:body:": { branch: "x" } });
  assert.deepEqual(askedIn(reply), ["g1/choice:body:"]);
});
