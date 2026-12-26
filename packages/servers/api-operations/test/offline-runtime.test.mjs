import assert from "node:assert/strict";
import { mock } from "node:test";
import test from "node:test";

const options = [];
const runtimes = [];
let failure;
mock.module("../dist/src/runtime.js", {
  namedExports: {
    createApiOperationsRuntime: async (input) => {
      options.push(input);
      if (failure) throw failure;
      const runtime = { closes: 0, runner: {}, close: () => { runtime.closes += 1; } };
      runtimes.push(runtime);
      return runtime;
    },
  },
});
const { offlineRuntime } = await import("./support/offline-runtime.mjs");

test("offline runtimes bind their identity, refuse network calls and register one deferred close each", async () => {
  const callbacks = [];
  const t = { after: (callback) => callbacks.push(callback) };
  const identities = [{ account_id: "first" }, { account_id: "second" }];
  for (const [index, identity] of identities.entries()) {
    const root = `corpus-${index}`;
    await offlineRuntime(t, identity, root);
    const input = options[index];
    assert.equal(input.corpus_root, root);
    assert.equal(await input.invocation(), identity);
    assert.equal(await input.credentials.acquire(), "test-token");
    await assert.rejects(globalThis.fetch(), { name: "Error", message: "no network in this test" });
    assert.equal(callbacks.length, index + 1);
    assert.equal(runtimes[index].closes, 0);
    callbacks[index]();
    assert.equal(runtimes[index].closes, 1);
  }
  failure = new Error("startup failed");
  await assert.rejects(offlineRuntime(t, identities[0], "missing"), (error) => error === failure);
  assert.equal(callbacks.length, identities.length);
});
