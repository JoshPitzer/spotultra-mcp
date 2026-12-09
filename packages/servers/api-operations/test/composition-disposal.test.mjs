import assert from "node:assert/strict";
import test, { mock } from "node:test";
import * as core from "@spotultra/server-core";

const failure = new Error("layers unavailable");
let closes;
let closeFailure;
mock.module("@spotultra/server-core", { namedExports: {
  ...core,
  loadOperationCorpus: async () => ({ catalog: {}, sources: {} }),
  createCorpusExecutor: () => ({ async close() {
    closes += 1;
    if (closeFailure) throw closeFailure;
  } }),
} });
mock.module("../dist/src/composition/layers.js", { namedExports: {
  loadApiLayers: async () => { throw failure; },
} });
const { createCorpusComposition } = await import("../dist/src/composition/corpus.js");

for (const cleanupFails of [false, true]) {
  test(`API composition failure releases its executor and preserves the startup error when cleanup ${cleanupFails ? "fails" : "succeeds"}`, async () => {
    closes = 0;
    closeFailure = cleanupFails ? new Error("close failed") : undefined;
    await assert.rejects(createCorpusComposition({ corpus_root: "/unused", downloads_root: "/unused", credentials: {} }), (error) => error === failure);
    assert.equal(closes, 1);
  });
}
