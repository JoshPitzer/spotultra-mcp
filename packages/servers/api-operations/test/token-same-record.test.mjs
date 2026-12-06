import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";

const goal = { operations: ["fabric/381"] };
const answers = {
  "g1/path_parameters:workspaceId": { match: { displayName: "Sales" } },
  "g1/path_parameters:itemId": { match: { displayName: "Lake", type: "Lakehouse" } },
};
const ref = "g1/path_parameters:shortcutPath";

test("a shortcut chosen by token among two with one name is read with its own path and name, which the request copies from the record", async (t) => {
  const sent = [];
  const api = await corpusRuntime(t, async (address) => {
    const path = decodeURIComponent(new URL(address).pathname);
    sent.push(path);
    if (path.endsWith("/v1/workspaces")) return json({ value: [{ id: "11111111-1111-4111-8111-111111111111", displayName: "Sales" }] });
    if (path.endsWith("/items")) return json({ value: [{ id: "22222222-2222-4222-8222-222222222222", displayName: "Lake", type: "Lakehouse" }] });
    if (path.endsWith("/shortcuts")) return json({ value: [{ name: "dup", path: "/Files" }, { name: "dup", path: "/Files/sub" }] });
    return json({ name: "dup", path: "/Files/sub", target: { type: "OneLake", oneLake: { workspaceId: "11111111-1111-4111-8111-111111111111", itemId: "22222222-2222-4222-8222-222222222222", path: "Tables/sales" } } });
  });
  const plan = async (given) => operationHandlers.operation_plan(api, { goal, answers: { ...answers, [ref]: given } });
  const named = { match: { name: "dup" } };
  const asked = await plan(named);
  const first = await settledRun(api, { plan_sha256: asked.plan_sha256, goal, answers: { ...answers, [ref]: named } }, signal);
  assert.equal(first.stop?.reason, "several_matches", JSON.stringify(first.stop));
  const token = first.questions[0].facts.candidates.find((candidate) => candidate.id === "/Files/sub").token;
  const chosen = await plan({ token });
  const done = await settledRun(api, { plan_sha256: chosen.plan_sha256, goal, answers: { ...answers, [ref]: { token } } }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.stop ?? done.outcome));
  const read = sent.filter((path) => /\/shortcuts\/.+/u.test(path));
  assert.equal(read.length, 1, JSON.stringify(sent));
  assert.match(read[0], /\/shortcuts\/\/?Files\/sub\/dup$/u);
});
