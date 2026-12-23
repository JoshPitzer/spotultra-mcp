import assert from "node:assert/strict";
import test from "node:test";
import { RunBatches } from "../dist/src/runs/execution-batches.js";
import { executionViolationsSay } from "../dist/src/runs/execution-failures.js";

const names = Array.from({ length: 130 }, (_, index) => `name-${index}`);

test("every violation of a request is said", () => {
  const said = executionViolationsSay({ violations: names.map((path) => ({ code: "missing_required", path })) });
  assert.deepEqual(names.filter((name) => !new RegExp(`${name}\\b`, "u").test(said)), []);
});

test("a file's stored result gives up its data when it is large, and never what Microsoft said about a failure", () => {
  const error = { error_code: "Failed", error_message: "x".repeat(20000) };
  const steps = new Map([["g1", { result: { data: "y".repeat(20000), operation_error: error } }], ["g2", { error }], ["g3", { result: { data: "y".repeat(20000) } }]]);
  RunBatches.prototype.compactFileResult({ steps });
  assert.deepEqual([...steps.values()], [{ result: { result_omitted: true, operation_error: error } }, { error }, { result: { result_omitted: true } }]);
});
