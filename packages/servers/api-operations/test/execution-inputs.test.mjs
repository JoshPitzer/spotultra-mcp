import assert from "node:assert/strict";
import test from "node:test";
import { RunInputs, Waiting } from "../dist/src/runs/execution-inputs.js";

function setup(inputs, options = {}) {
  const steps = ["g1", "g2", "g3"].map((key) => ({ key, operation: `fixture/${key}`, effect: "write" }));
  const item = { index: 0, name: "Record", steps: new Map() };
  const run = { plan: { inputs, steps }, items: [item], conversions: [], notes: [] };
  const composed = [], released = [], forgotten = [];
  const pending = [{ step: "g1", item: 0, composed: { id: "pending" } }];
  const catalog = {
    preparedForm: (operation) => ({ standIn: (member) => options.placeholder ? options.placeholder(operation, member) : `placeholder:${member}` }),
    slots: async () => new Set(options.slots ?? ["body:id", "body:missing", "body:copy", "body:content"]),
  };
  const resolver = new RunInputs({
    corpus: { operation: (operation) => ({ plane: "fixture", reference_id: operation.split("/")[1] }) },
    invoker: {
      compose: async (target) => {
        composed.push(target);
        return options.compose ? options.compose(target) : { composed: { id: target.id } };
      },
      release: (entry) => released.push(entry),
    },
  }, run, { forgetResult: (owner, step) => forgotten.push([owner.index, step]) }, { selectedAt: () => undefined }, catalog, { extract: () => options.extracted });
  return { resolver, run, item, steps, pending, composed, released, forgotten };
}

const input = (step, member, binding) => ({ ref: `${step}/${member}`, step, member, binding });
const handOver = (step = "g1") => ({ kind: "hand_over", step, returns: "response:id" });

for (const outcome of [undefined, "awaiting_confirmation"]) {
  test(`rehearsal substitutes recursive hand-overs and missing bindings with producer ${outcome ?? "absent"}, then ordinary resolution still waits`, async () => {
    const original = input("g1", "body:id", handOver("producer"));
    const copy = input("g2", "body:copy", { kind: "context", ref: "alias" });
    const missing = input("g2", "body:missing", { kind: "select", step: "selection" });
    const made = setup([
      original,
      { ...input("g1", "body:alias", { kind: "same_as", ref: original.ref }), ref: "alias" },
      copy, missing,
      input("g2", "body:omitted", { kind: "value", value: undefined }),
      input("g2", "body:unbound", undefined),
    ]);
    if (outcome) made.item.steps.set("producer", { outcome });
    await made.resolver.rehearse(made.steps.slice(0, 2), [made.item], made.pending);
    assert.deepEqual(made.composed.map(({ values }) => values), [{ "body:copy": "placeholder:body:copy", "body:missing": "placeholder:body:missing" }]);
    assert.deepEqual(made.released, [{ id: "g2" }]);
    assert.throws(() => made.resolver.resolveBinding(copy, copy.binding, made.item), (error) => error instanceof Waiting && error.step === "producer");
    assert.deepEqual(made.resolver.memberValues("g2", { ...made.item, conditionValues: new Map([["alias", "real"]]) }), [{ member: "body:copy", value: "real" }]);
  });
}

for (const unavailable of ["missing", "throws"]) {
  test(`a ${unavailable} placeholder skips only that rehearsal`, async () => {
    const made = setup([input("g2", "body:id", handOver()), input("g3", "body:id", handOver())], {
      placeholder: (operation) => {
        if (operation === "fixture/g3") return "available";
        if (unavailable === "throws") throw new Error("cannot resolve placeholder");
      },
    });
    await made.resolver.rehearse(made.steps, [made.item], made.pending);
    assert.deepEqual(made.composed.map(({ id, values }) => [id, values]), [["g3", { "body:id": "available" }]]);
    assert.deepEqual(made.released, [{ id: "g3" }]);
  });
}

test("carried producer inputs use the rehearsal context and their nested placeholder violations are ignored", async () => {
  const made = setup([
    input("g1", "body:content", { kind: "select", step: "selection" }),
    input("g2", "body:content", { ...handOver(), carries: [{ input: "body:content.name", from_producer: "body:content" }] }),
  ], {
    extracted: {},
    slots: ["body:content.name"],
    compose: () => ({ error: { violations: [{ key: "body:content.name", code: "invalid" }] } }),
  });
  made.item.steps.set("g1", { outcome: "completed" });
  await made.resolver.rehearse(made.steps.slice(0, 2), [made.item], made.pending);
  assert.deepEqual(made.composed.map(({ values }) => values), [{ "body:content.name": "placeholder:body:content" }]);
  assert.deepEqual(made.forgotten, []);
  assert.deepEqual(made.resolver.memberValues("g2", made.item), [{ member: "body:content", value: {} }]);
});

test("composition errors retain real violations and release and forget pending writes", async () => {
  const own = { key: "body:copy", code: "invalid" };
  const made = setup([input("g2", "body:id", handOver()), input("g2", "body:copy", { kind: "value", value: "bad" })], {
    compose: () => ({ error: { code: "invalid_input", violations: [{ key: "body:id", code: "invalid" }, own] } }),
  });
  await assert.rejects(made.resolver.rehearse(made.steps.slice(0, 2), [made.item], made.pending), (error) => {
    assert.equal(error.reason, "compose_refused");
    assert.deepEqual(error.facts, { operation: "fixture/g2", after: "fixture/g1", error: { code: "invalid_input", violations: [own] } });
    return true;
  });
  assert.deepEqual(made.released, [{ id: "pending" }]);
  assert.deepEqual(made.forgotten, [[0, "g1"]]);
});

test("overlapping rehearsals keep their own substituted members while composition is pending", async () => {
  const entered = Promise.withResolvers(), finish = Promise.withResolvers();
  const made = setup([input("g2", "body:id", handOver()), input("g3", "body:copy", handOver())], {
    compose: async ({ id }) => {
      if (id === "g2") { entered.resolve(); await finish.promise; }
      return { error: { violations: [{ key: id === "g2" ? "body:id" : "body:copy", code: "invalid" }] } };
    },
  });
  const first = made.resolver.rehearse(made.steps.slice(0, 2), [made.item], made.pending);
  await entered.promise;
  try { await made.resolver.rehearse([made.steps[0], made.steps[2]], [made.item], made.pending); }
  finally { finish.resolve(); }
  await first;
  assert.deepEqual(made.forgotten, []);
  assert.deepEqual(made.released, []);
});
