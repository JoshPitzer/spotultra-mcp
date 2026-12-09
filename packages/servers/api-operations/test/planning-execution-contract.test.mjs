import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import * as contract from "../dist/src/planning/execution-contract.js";
import { selectSpec } from "../dist/src/planning/identity-inputs.js";
import { ref, ownListRef } from "../dist/src/planning/step-context.js";
import { testsMet, countRange, conditionMembers } from "../dist/src/planning/where.js";

test("runs consumes only the explicit planning execution contract", async () => {
  const runs = new URL("../src/runs/", import.meta.url);
  for (const name of await readdir(runs)) {
    if (!name.endsWith(".ts")) continue;
    const source = await readFile(new URL(name, runs), "utf8");
    const dependencies = [...source.matchAll(/(?:from\s+|import\s*)["'](\.\.\/planning\/[^"']+)["']/gu)].map((match) => match[1]);
    assert.ok(dependencies.every((path) => path === "../planning/execution-contract.js"), name);
    assert.doesNotMatch(source, /planningConfig/u, name);
  }
  assert.equal(contract.planningConfig, undefined);
  assert.equal(contract.ref, undefined);
});

test("references preserve nested owners, member punctuation and item keys without encoding", () => {
  for (const owner of ["g1", "g1/body:items", "fabric/381"]) {
    for (const member of ["path_parameters:id", "body:settings[].a/b%2F", ""]) {
      const reference = contract.inputReference(owner, member);
      assert.equal(reference, owner + "/" + member);
      assert.equal(reference, ref(owner, member));
      assert.equal(contract.referenceMember(reference, owner), member);
    }
    assert.equal(contract.ownListRef(owner), ownListRef(owner));
    assert.equal(contract.itemReference(owner, 0), owner + "/0");
    assert.equal(contract.itemReference(owner, -1), owner + "/-1");
  }
  assert.equal(contract.referenceMember("g10/body:id", "g1"), undefined);
  assert.equal(contract.referenceMember("g1", "g1"), undefined);
});

test("selection validation and condition truth use the planner's single implementations", () => {
  assert.equal(contract.selectSpec, selectSpec);
  assert.equal(contract.testsMet, testsMet);
  assert.equal(contract.countRange, countRange);
  assert.equal(contract.conditionMembers, conditionMembers);
  const source = { records: "value[]", match_on: ["value[].displayName"], select_by: [{ member: "value[].type" }] };
  const listFor = () => ({ conditions: [{ member: "value[].size", compare: "number" }] });
  assert.deepEqual(contract.selectSpec("g1/body:item", { match: { displayName: "Sales", type: "Report", size: 2 } }, source, listFor), { step: "g1/body:item", match: { "value[].displayName": "Sales", "value[].type": "Report", "value[].size": 2 } });
  assert.deepEqual(contract.selectSpec("g1/body:item", { token: "opaque/a%2Fb" }, source, listFor), { step: "g1/body:item", token: "opaque/a%2Fb" });
  for (const match of [{ unknown: "x" }, { displayName: " " }, { displayName: {} }, { displayName: [] }]) {
    let expected;
    try { selectSpec("g1/body:item", { match }, source, listFor); } catch (error) { expected = error; }
    assert.ok(expected);
    assert.throws(() => contract.selectSpec("g1/body:item", { match }, source, listFor), (error) => error.constructor === expected.constructor && error.code === expected.code && error.message === expected.message);
  }
  const after = { member: "value[].at", compare: "date", tests: [{ operator: "after", operand: "2026-01-01" }] };
  assert.equal(contract.testsMet(after)("2026-01-01T23:59:59Z"), false);
  assert.equal(contract.testsMet(after)("2026-01-02T00:00:00Z"), true);
  const oldest = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(contract.boundedAfter([after], after.member, oldest), true);
  assert.equal(contract.boundedAfter([{ ...after, tests: [{ operator: "before", operand: "2026-01-01" }] }], after.member, oldest), false);
  assert.equal(contract.boundedAfter([{ branches: [[after], [{ ...after, member: "other" }]] }], after.member, oldest), false);
});

test("the shared request protocol exposes only the unchanged execution member names", () => {
  assert.deepEqual(contract.planRequestMembers, { goal: "goal", answers: "answers", expand: "expand", condition_forms_seen: "condition_forms_seen" });
  assert.deepEqual(contract.runRequestMembers, {
    run_id: "run_id", plan_sha256: "plan_sha256", start_token: "start_token",
    modes: { confirm: "confirm", continue: "continue", discard: "discard", read: "read", status: "status", wait: "wait", cancel: "cancel" },
    read: { offset: "offset", limit: "limit", step: "step", records_read: "records_read", choices: "choices", evidence: "evidence", targets: "targets", confirmation: "confirmation", items: "items", not_completed: "not_completed" },
  });
  assert.equal(contract.runReadMembers, contract.runRequestMembers.read);
  assert.equal(contract.pathParameter("path_parameters:workspaceId"), true);
  assert.equal(contract.pathParameter("body:workspaceId"), false);
  assert.equal(contract.parentPathParameter("/workspaces/{workspaceId}/items/{itemId}", "path_parameters:workspaceId"), true);
  assert.equal(contract.parentPathParameter("/workspaces/{workspaceId}/items/{itemId}", "path_parameters:itemId"), false);
});
