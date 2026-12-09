import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parse } from "@babel/parser";
import { RunReview } from "../dist/src/runs/review.js";
import { RunStateOwner } from "../dist/src/runs/state.js";
import { RunLifecycle } from "../dist/src/runs/lifecycle.js";
import { runsConfig } from "../dist/src/runs/config.js";

test("one run review method issues the confirmation and enters needs_confirmation", async () => {
  const root = fileURLToPath(new URL("../src/runs/", import.meta.url));
  const issuers = [];
  const transitions = [];
  function visit(node, owner) {
    if (node === null || typeof node !== "object") return;
    if (node.type === "ClassMethod") owner += "." + node.key.name;
    if (node.type === "AssignmentExpression" && node.left.type === "MemberExpression") {
      const property = node.left.property.name ?? node.left.property.value;
      if (property === "confirmation") issuers.push(owner);
      if (property === "status" && node.right.property?.name === "needs_confirmation") transitions.push(owner);
    }
    if (node.type === "CallExpression" && node.callee.type === "MemberExpression" && node.callee.property.name === "status" && node.callee.object.type === "MemberExpression" && node.callee.object.property.name === "lifecycle" && node.arguments[0]?.property?.name === "needs_confirmation") transitions.push(owner);
    for (const child of Object.values(node)) visit(child, owner);
  }
  for (const file of await readdir(root, { recursive: true })) {
    if (file.endsWith(".ts")) visit(parse(await readFile(join(root, file), "utf8"), { sourceType: "module", plugins: ["typescript"] }).program, file);
  }
  assert.equal(issuers.length, 1);
  assert.match(issuers[0], /^review\.ts\./u);
  assert.deepEqual(transitions, issuers);
});

test("ordinary, record and file confirmations bind their evidence and nonce with the original skip eligibility", () => {
  const now = 1700000000000;
  const digest = (values) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
  for (const stage of ["ordinary", "records", "files"]) {
    for (const count of [1, 2]) for (const once of [false, true]) for (const skip of [false, true]) for (const withheld of [false, true]) {
      const step = once ? "once" : "each";
      const items = Array.from({ length: count }, (_, index) => ({ index, ...(withheld && index === 0 ? { withheld: "reason" } : {}) }));
      const run = {
        id: "run", owner: "account", plan: { plan_sha256: "plan", set: { once: ["once"] } }, items,
        selections: new Map(), kinFailures: new Map(), withheld: withheld ? [{ id: "held" }] : [],
        ...(stage === "records" ? { recordRun: { evidence: "records" } } : {}), ...(skip ? { on_failure: "skip" } : {}),
      };
      const review = new RunReview(new RunStateOwner(run).review(), new RunLifecycle(run), () => now, () => [], () => "nonce");
      const request = { step, item: 0, composed: { sha256: "request" } };
      const reviewed = [{ step, item: 0 }];
      const binding = [];
      if (stage === "ordinary") {
        review.confirm([request]);
        binding.push([[step, 0, "request", null, false, null]], run.withheld.map((entry) => entry.id), []);
      } else {
        review.confirmReviewed({ digest: "stage", reviewed });
        binding.push("stage", 1);
        if (stage === "records") binding.push("records", createHash("sha256").digest("hex"));
      }
      const eligible = count - (withheld && stage !== "files" ? 1 : 0);
      const canSkip = !skip && eligible > 1 && !once;
      const evidence = digest([run.id, run.owner, run.plan.plan_sha256, run.on_failure ?? null, canSkip, createHash("sha256").digest("hex"), ...binding]);
      const bound = [evidence, "nonce"];
      const passing = digest([...bound, runsConfig.limits.skip_failures.digest_marker]);
      const expected = {
        digest: skip ? passing : digest(bound), recheckAfter: now + runsConfig.limits.review_recheck_ms, evidence, writes: stage === "ordinary" ? [request] : [],
        ...(stage === "ordinary" ? {} : { reviewed }),
        ...(!skip && eligible > 1 && !once ? { skip_digest: passing } : {}),
      };
      assert.deepEqual(run.confirmation, expected, JSON.stringify({ stage, count, once, skip, withheld }));
      assert.equal(run.status, runsConfig.codes.statuses.needs_confirmation);
    }
  }
});
