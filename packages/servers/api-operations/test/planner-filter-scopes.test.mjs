import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, planningCorpus, roleHandlers, workspaces } from "./fixtures/chains.mjs";
import { settledRunner } from "./support/runs.mjs";

for (const nested of [false, true]) {
  test(`QA F2 related-name lookup preserves workspace scope within nested OR: ${nested}`, async (t) => {
    const corpus = planningCorpus();
    const source = workspaces.slice(0, 2);
    const said = "remove assignments granted through Archive or role Viewer from every workspace";
    const invoker = fakeInvoker(roleHandlers({
      "fabric/1": () => completed({ value: source }),
      "fabric/4": (values) => {
        assert.ok(source.some((workspace) => workspace.id === values["path:workspaceId"]));
        return completed({ value: [{ id: values["path:workspaceId"], displayName: "Archive" }] });
      },
      "fabric/75": () => completed({ value: source.map(({ id }) => ({ id, role: "Owner", grant: { origin: { folderId: id } } })) }),
    }));
    const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
    t.after(() => runner.close());
    const goal = { operations: ["fabric/77"], need: { said } };
    const answers = {
      "g1/path_parameters:workspaceId": nested ? { from: "person", said: "every workspace", set: "all" } : { from: "person", said: "workspace ABC", match: { displayName: "ABC" } },
      "g1/path_parameters:workspaceRoleAssignmentId": { from: "person", said, set: { where: { $or: [{ $or: [{ "grant.origin.folderId": { match: { displayName: "Archive" } } }, { role: "Viewer" }] }, { role: "Viewer" }] } } },
    };
    const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
    assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
    const view = await runner.handle({ goal, answers, plan_sha256: plan.plan_sha256 }, context, new AbortController().signal);
    assert.equal(view.status, "needs_confirmation", JSON.stringify(view));
    assert.equal(view.confirmation.set.count, nested ? 2 : 1);
    assert.deepEqual(invoker.sent.filter((entry) => entry.id === "fabric/4").map((entry) => entry.values["path:workspaceId"]), source.slice(0, nested ? 2 : 1).map((workspace) => workspace.id));
    assert.equal(invoker.sent.some((entry) => entry.id === "fabric/77"), false);
  });
}
