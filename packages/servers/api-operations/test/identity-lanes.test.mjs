import assert from "node:assert/strict";
import test from "node:test";
import { context, corpusRuntime, json, signal } from "./support/corpus.mjs";

test("public sends and run sends preserve the caller and select the credential required by the operation", async (t) => {
  const credentials = [];
  const headers = [];
  const runtime = await corpusRuntime(t, async (_url, init) => {
    headers.push(new Headers(init.headers).get("authorization"));
    return json({ value: [] });
  }, {
    credentials: {
      async acquire(_resource, caller) {
        credentials.push(["delegated", caller]);
        return "delegated-fixture";
      },
      async acquireApplication(_resource, caller) {
        credentials.push(["application", caller]);
        return "application-fixture";
      },
    },
  });
  for (const [id, identity, lane] of [["268", "application_only", "application"], ["121", "delegated_only", "delegated"], ["132", "either", "delegated"]]) {
    const target = { plane: "power-bi", id, values: {} };
    const form = JSON.parse((await runtime.executor.form({ plane: target.plane, id })).text);
    assert.equal(form.execution_identity, identity);
    await runtime.executor.send({ ...target, operation_sha256: form.operation_sha256 }, context, signal);
    const attempt = await runtime.executor.invoker.compose(target);
    assert.ok(attempt.composed);
    const result = await runtime.executor.invoker.send(attempt.composed, context, signal, {});
    assert.equal(result.sent, true);
    assert.deepEqual(credentials.splice(0), [[lane, context], [lane, context]]);
    assert.deepEqual(headers.splice(0), Array(2).fill("Bearer " + lane + "-fixture"));
  }
});
