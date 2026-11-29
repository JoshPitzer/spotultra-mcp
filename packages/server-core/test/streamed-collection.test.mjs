import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { scanSavedJson } from "../dist/src/execution/saved-json.js";

function saved(source, controller, changed = false) {
  const bytes = Buffer.from(source);
  let passes = 0;
  const downloads = {
    async *chunks() {
      ++passes;
      for (const byte of bytes) {
        yield Buffer.from([byte]);
        if (controller) controller.abort();
      }
      if (changed && passes > 1) yield Buffer.from(" ");
    },
  };
  return { downloads, file: { sha256: createHash("sha256").update(bytes).digest("hex") } };
}

test("a streamed collection uses the final JSON member, preserves metadata and decodes split UTF-8", async () => {
  const { downloads, file } = saved('{"nested":{"rows":[0]},"nested":{"rows":[1],"rows":["🧮", ["a"], null, false]},"after":true}');
  const selected = [];
  const body = await scanSavedJson(downloads, file, { members: ["nested", "rows"] }, (metadata, values) => {
    assert.equal(metadata.after, true);
    selected.push(...values);
  });
  assert.deepEqual(selected, ["🧮", ["a"], null, false]);
  assert.deepEqual(body, { nested: { rows: [] }, after: true });
});

test("a changed saved file and caller cancellation cannot produce a verified selection", async () => {
  const changed = saved("[1,2]", undefined, true);
  await assert.rejects(scanSavedJson(changed.downloads, changed.file, { members: [] }, () => {}), { code: "file_changed" });
  const controller = new AbortController();
  const aborted = saved("[1,2]", controller);
  await assert.rejects(scanSavedJson(aborted.downloads, aborted.file, { members: [] }, () => {}, controller.signal), { code: "operation_cancelled" });
});

test("invalid UTF-8 inside a JSON string fails streaming validation", async () => {
  const { downloads, file } = saved(Buffer.from([91, 34, 255, 34, 93]));
  await assert.rejects(scanSavedJson(downloads, file, { members: [] }, () => {}), SyntaxError);
});
