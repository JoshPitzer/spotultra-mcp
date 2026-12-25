import assert from "node:assert/strict";
import test from "node:test";
import { takesFile } from "../dist/src/planning/input-forms.js";
import { readAnswer, readElements } from "../dist/src/planning/readings.js";
import { planView } from "../dist/src/planning/view.js";
import { likelyValues } from "../dist/src/planning/words.js";
import { corpusRuntime, sharedRuntime, signal } from "./support/corpus.mjs";
import { contractOf, guid, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { planOf, rowsOf } from "./support/plan-groups.mjs";
import { settledRun } from "./support/runs.mjs";
import { fakeService } from "./support/service.mjs";
import { refusedAs } from "./support/refusals.mjs";

const goalOf = (id) => ({ operations: [id] });
const outcome = (api, id, answers) => planOf(api, { goal: goalOf(id), answers }).then((plan) => ({ plan }), (error) => ({ error }));
const settled = ({ inputs, questions, blocked, steps }) => JSON.stringify([inputs, questions, blocked, steps]);
const contextOf = async (api, id) => ({ key: "g1", goalIndex: 0, operation: api.planning.operation(id), loaded: api.planning.valueSource(id), form: await api.planning.form(id), bound: new Map(), depth: 0 });
const timeForms = ["time-of-day-hh:mm", "time-of-day-hh:00-or-hh:30"];
const valueKinds = ["person", "option", "gap"];
const guarded = (form, member) => form.credential(member) !== undefined || form.secretInput(member) !== undefined || form.sqlToken(member) !== undefined;

const notOne = (value) => [`${value}, ${value}`, `${value}; ${value}`, `${value}\n${value}`, `${value} and ${value}`, `${value} or ${value}`, `not ${value}`, `all except ${value}`, "all", "None", "any", "", "  "];

async function everyMember(api, visit) {
  for (const id of liveOperations) {
    const context = await contextOf(api, id);
    for (const member of valueSourceOf(id).members) await visit(id, context, member, `${id} ${member.member}`);
  }
}

test("an ID, a value and a list given without their form plan exactly as the taught form does, for every operation", async (t) => {
  const api = await sharedRuntime();
  const seen = { id: 0, value: 0, list: 0, refused: 0 };
  for (const id of liveOperations) {
    const bare = await planOf(api, { goal: goalOf(id), answers: {} });
    const context = await contextOf(api, id);
    const { form } = context;
    const same = async (kind, ref, taught, loose) => {
      const expected = await outcome(api, id, { [ref]: taught });
      if (expected.plan === undefined) { seen.refused += 1; return; }
      for (const answer of loose) {
        const { plan, error } = await outcome(api, id, { [ref]: answer });
        assert.equal(error, undefined, `${id} ${ref}: ${error?.message}`);
        assert.equal(settled(plan), settled(expected.plan), `${id} ${ref} ${JSON.stringify(answer)}`);
        assert.equal(JSON.stringify(planView(plan)), JSON.stringify(planView(expected.plan)), `${id} ${ref}`);
      }
      seen[kind] += 1;
    };
    for (const member of valueSourceOf(id).members.filter((entry) => !entry.member.includes("[]"))) {
      const ref = `g1/${member.member}`;
      const taken = form.taken(member.member);
      if (member.kind === "identity" && (taken?.items ?? taken)?.format === "uuid") await same("id", ref, { id: guid(1) }, [guid(1), { value: guid(1) }]);
      const value = form.standIn(member.member);
      if (valueKinds.includes(member.kind) && member.lookup === undefined && !guarded(form, member.member) && value !== undefined && !takesFile(context, member)) await same("value", ref, { value }, [value]);
    }
    for (const list of bare.written_lists) {
      const [name] = list.members;
      await same("list", list.ref, { each: [{ [name]: "sent" }] }, [[{ [name]: "sent" }], { value: [{ [name]: "sent" }] }, { value: { [name]: "sent" } }]);
    }
  }
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.id > 1000 && seen.value > 500 && seen.list > 60, JSON.stringify(seen));
});

test("a text is read as a number, and one value as a list of one, only where the contract takes nothing else and nothing is lost", async (t) => {
  const api = await sharedRuntime();
  const seen = { number: 0, one: 0, text: 0 };
  await everyMember(api, (id, context, member, label) => {
    if (!valueKinds.includes(member.kind) || member.member.includes("[]") || guarded(context.form, member.member)) return;
    const taken = context.form.taken(member.member);
    const read = (value) => readAnswer(context, member, "g1/x", { value });
    if (["integer", "number"].includes(taken?.type)) {
      assert.deepEqual(read("10"), { value: 10, word: "10" }, label);
      for (const value of ["010", "1e3", "+1", " 1", "1.0", "", "ten", "9007199254740993"]) { const answer = { value }; assert.equal(readAnswer(context, member, "g1/x", answer), answer, `${label} ${value}`); }
      seen.number += 1;
    }
    if (taken?.type === "string") {
      for (const value of ["10", "007", "true", "a,b", guid(1), 10, true, ["a"]]) { const answer = { value }; assert.equal(readAnswer(context, member, "g1/x", answer), answer, `${label} ${JSON.stringify(value)}`); }
      seen.text += 1;
    }
    if (taken?.type === "array" && taken.items?.type === "string") {
      const one = timeForms.includes(member.form?.named) ? "07:00" : "a";
      assert.deepEqual(read(one), { value: [one], word: one }, label);
      for (const text of notOne(one)) assert.throws(() => read(text), refusedAs("g1/x", "takes a list"), `${label} ${JSON.stringify(text)}`);
      if (one !== "a") for (const text of ["9am", "7:00", "24:00", "07:00:00"]) assert.equal(context.form.violations(member.member, read(text).value)[0]?.bound, "pattern", `${label} ${text}`);
      seen.one += 1;
    }
  });
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.number > 50 && seen.one > 20 && seen.text > 500, JSON.stringify(seen));
});

test("a secret is never read another way or repeated, and a name, several IDs or all records are never read as one record", async (t) => {
  const api = await sharedRuntime();
  const seen = { guarded: 0, identity: 0 };
  await everyMember(api, async (id, context, member, label) => {
    if (guarded(context.form, member.member)) {
      for (const value of ["secret-text-1", "10", guid(1)]) {
        const answer = { value };
        assert.equal(member.kind === "identity" ? answer : readAnswer(context, member, "g1/x", answer), answer, label);
        assert.throws(() => readAnswer(context, member, "g1/x", { raw: value }), (error) => !JSON.stringify([error.message, error.details]).includes(value), label);
      }
      seen.guarded += 1;
      return;
    }
    if (member.kind !== "identity") return;
    for (const answer of [{ set: "all" }, { set: { where: { displayName: "x" } } }, { value: "Sales" }, { value: [guid(1), guid(2)] }, { value: "all" }, { value: 7 }]) assert.equal(readAnswer(context, member, "g1/x", answer), answer, label);
    for (const raw of ["all", "Sales", [guid(1), guid(2)], 7, true]) assert.throws(() => readAnswer(context, member, "g1/x", { raw }), refusedAs("g1/x", "a record is named with"), label);
    seen.identity += 1;
  });
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.guarded > 20 && seen.identity > 1500, JSON.stringify(seen));
});

test("a payload given as an object is the JSON file it stands for, byte for byte, and is refused for any other file", async (t) => {
  const api = await sharedRuntime();
  const content = { b: 1, a: ["x", { file: "kept", other: null }], text: "\u00e9" };
  let lists = 0;
  await everyMember(api, async (id, context, member, label) => {
    if (member.encoded === undefined || !member.member.endsWith("[].payload")) return;
    const list = member.member.slice(0, -"[].payload".length);
    const encoded = Buffer.from(JSON.stringify(content)).toString("base64");
    const read = (path, payload) => readElements(context, member, `g1/${list}`, "payload", [{ path, payload }]).values;
    for (const path of ["a.json", "x/.platform", "n.IPYNB", "d.pbir", "d.pbism", "m.bim"]) assert.deepEqual(read(path, content), [encoded], label);
    assert.deepEqual(read("a.json", [1]), ["WzFd"], label);
    for (const [path, payload] of [["a.py", content], ["a.tmdl", content], ["json", content], ["a.json", { count: 2 ** 60 }]]) assert.throws(() => read(path, payload), (error) => error.message.includes("written as JSON"), label);
    for (const payload of [{ file: "a.json" }, { returned: { step: "g1", member: "id" } }, "e30="]) assert.deepEqual(read("a.py", payload), [payload], label);
    for (const payload of [{}, [], { value: { a: 1 } }, { id: "x" }, { each: [{ a: 1 }] }, { path: "a.json" }, { path: "a.json", fill: { a: { step: "g1", member: "id" } } }, { set: "all" }, { branch: "x" }, { token: "x" }, { same_as: "x" }, { from_record: { set: "a", member: "b" } }, { text: "e30=" }, { content: "e30=" }, { base64: "e30=" }]) assert.throws(() => read("a.json", payload), refusedAs(`g1/${list}`, "is not taken as a file's content"), `${label} ${JSON.stringify(payload)}`);
    assert.deepEqual(read("a.json", { value: "e30=" }), ["e30="], label);
    for (const payload of [{ version: "4.0" }, { text: { a: 1 } }, { text: "a", other: 1 }]) assert.deepEqual(read("a.json", payload), [Buffer.from(JSON.stringify(payload)).toString("base64")], label);
    const answers = (payload) => ({ [`g1/${list}`]: { each: [{ path: "a.json", payload, payloadType: "InlineBase64" }] } });
    const names = contractOf(id).body.members.find((entry) => `body:${entry.name}` === list).items.members.map((entry) => entry.name);
    if (!names.includes("payloadType")) return;
    const [given, taught] = await Promise.all([content, encoded].map((payload) => outcome(api, id, answers(payload))));
    assert.equal(given.error?.message, taught.error?.message, label);
    if (given.plan !== undefined) {
      const payload = ({ ref }) => ref === `g1/${member.member}`;
      const row = given.plan.inputs.find(payload);
      assert.deepEqual([row.shown_as, row.mapped_from], ["JSON", ["a.json"]], label);
      const { shown_as: _shown, mapped_from: _from, ...bare } = row;
      assert.equal(settled({ ...given.plan, inputs: given.plan.inputs.map((input) => payload(input) ? bare : input) }), settled(taught.plan), label);
      assert.equal(JSON.stringify(planView(given.plan)).includes(encoded), false, label);
    }
    lists += 1;
  });
  t.diagnostic(String(lists));
  assert.ok(lists >= 95, String(lists));
});

test("no trap is ever planned as a value: every list input asks or refuses, bare, as a value and as the element of a list of allowed values", async (t) => {
  const api = await sharedRuntime();
  const seen = { inputs: 0, refused: 0, asked: 0 };
  await everyMember(api, async (id, context, member, label) => {
    const fixed = member.kind === "fixed_values" && member.source.fixed_value === undefined;
    if (!fixed && !valueKinds.includes(member.kind) || member.member.includes("[]") || guarded(context.form, member.member) || member.lookup !== undefined) return;
    const taken = context.form.taken(member.member);
    if (taken?.type !== "array" || taken.items?.type !== "string") return;
    const ref = `g1/${member.member}`;
    const allowed = fixed ? await api.planning.enumValues(member.source.enum_ref) : [];
    const value = allowed[0] ?? "a.test";
    const known = new Set([...allowed, ...Object.values(member.meanings ?? {}).flat()].map((entry) => String(entry).toLowerCase()));
    for (const text of notOne(value).filter((entry) => !known.has(entry.trim().toLowerCase()))) for (const answer of [text, { value: text }, ...(fixed ? [{ value: [text] }] : [])]) {
      const { plan, error } = await outcome(api, id, { [ref]: answer });
      if (plan === undefined) { assert.ok(error.message.includes(ref), `${label} ${JSON.stringify(answer)}: ${error.message}`); seen.refused += 1; continue; }
      const input = plan.inputs.find((entry) => entry.ref === ref);
      assert.equal(plan.runnable, false, `${label} ${JSON.stringify(answer)}`);
      assert.equal(input?.binding, undefined, `${label} ${JSON.stringify(answer)}`);
      seen.asked += 1;
    }
    seen.inputs += 1;
  });
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.inputs > 40 && seen.asked > 100 && seen.refused > 800, JSON.stringify(seen));
});

test("an object without an answer form is refused for every input, with the form to send and together with the open questions", async () => {
  const api = await sharedRuntime();
  for (const id of liveOperations) for (const { member } of valueSourceOf(id).members) {
    const ref = `g1/${member}`;
    for (const given of [{ valeu: "text" }, { match_: { displayName: "x" } }]) {
      const { error } = await outcome(api, id, { [ref]: given });
      assert.equal(error?.code, "answers_refused", `${id} ${member}`);
      assert.ok(error.message.includes(`${ref}: an answer is an object with exactly one of`) && error.message.includes('{"value": {...}}'), error.message);
    }
  }
  const { error } = await outcome(api, "fabric/370", { "g1/body:executionData": { parameters: { a: "b" } } });
  assert.ok(rowsOf(error.details.reply.questions).some((question) => question.ref === "g1/path_parameters:workspaceId"));
});

test("every element of a list is held to the form its input names, in a list of any length", async (t) => {
  const api = await sharedRuntime();
  let lists = 0;
  await everyMember(api, async (id, context, member, label) => {
    if (!timeForms.includes(member.form?.named)) return;
    const ref = `g1/${member.member}`;
    const type = valueSourceOf(id).members.find((entry) => entry.member === "body:configuration.type");
    const branch = type === undefined ? {} : { [`g1/${type.member}`]: { value: "Daily" } };
    for (const value of [["9am"], ["25:00"], ["07:00; 13:00"], ["07:00", "7:30"]]) for (const answer of [value, { value }]) {
      const { error } = await outcome(api, id, { ...branch, [ref]: answer });
      assert.ok([value, value.at(-1)].some((shown) => error?.message.includes(`${ref}: the value ${JSON.stringify(shown)} cannot be sent`)) && error.message.includes(member.form.named), `${label}: ${error?.message}`);
    }
    const { error } = await outcome(api, id, { ...branch, [ref]: ["07:00", "13:30"] });
    assert.ok(!error?.message.includes(ref), `${label}: ${error?.message}`);
    lists += 1;
  });
  t.diagnostic(String(lists));
  assert.ok(lists >= 18, String(lists));
});

test("the question after a text that names several values suggests every one of them", () => {
  const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  for (const text of ["Monday, Tuesday", "Tuesday;Monday", "Monday and Tuesday", "monday | tuesday"]) assert.deepEqual(likelyValues([text], days), ["Monday", "Tuesday"], text);
  assert.deepEqual(likelyValues(["Monday, Wednesday, Friday"], days), ["Monday", "Wednesday", "Friday"]);
});

test("many files given as objects are named by their list in one row", async () => {
  const api = await sharedRuntime();
  const list = "g1/body:definition.parts";
  const files = Array.from({ length: 40 }, (_, index) => ({ path: `definition/pages/p${index}/page.json`, payload: { name: `p${index}` }, payloadType: "InlineBase64" }));
  const { plan, error } = await outcome(api, "fabric/568", { [list]: files });
  assert.equal(error, undefined, error?.message);
  assert.deepEqual(rowsOf(planView(plan).read_as).filter((row) => row.ref.endsWith("payload")), [{ ref: `${list}[].payload`, value: "JSON", word: list }]);
});

test("what was read another way is shown again where the write is approved", async (t) => {
  const runtime = await corpusRuntime(t, fakeService([]));
  const answers = { "g1/path_parameters:workspaceId": guid(1), "g1/body:displayName": "Reader", "g1/body:definition.parts": [{ path: "notebook-content.ipynb", payload: { nbformat: 4 } }] };
  const pending = await settledRun(runtime, { goal: goalOf("fabric/509"), answers }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? null));
  assert.deepEqual(rowsOf(pending.confirmation.read_as), [
    { ref: "g1/body:definition.format", value: "ipynb", word: "notebook-content.ipynb" },
    { ref: "g1/body:definition.parts[].payload", value: "JSON", word: ["notebook-content.ipynb"] },
  ]);
});
