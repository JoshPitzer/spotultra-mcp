import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { itemsOf, withItems } from "../dist/src/execution/collection.js";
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

test("a streamed collection is found under an alias or another case, and lists it does not select are kept whole", async () => {
  const scan = async (text, collection) => {
    const { downloads, file } = saved(text);
    const selected = [];
    const body = await scanSavedJson(downloads, file, collection, (_metadata, values) => selected.push(...values));
    return { selected, body };
  };
  assert.deepEqual(await scan('{"Rows":[1,2]}', { members: ["rows"], aliases: ["Rows"] }), { selected: [1, 2], body: { Rows: [] } });
  assert.deepEqual(await scan('{"ROWS":[1,2],"other":[3]}', { members: ["rows"], declared: ["rows", "other"] }), { selected: [1, 2], body: { other: [3], rows: [] } });
  assert.deepEqual(await scan('{"rows":[1],"ROWS":[2]}', { members: ["rows"], declared: ["rows"] }), { selected: [1], body: { rows: [], ROWS: [2] } });
  assert.deepEqual(await scan('{"ROWS":[1],"Rows":[2]}', { members: ["rows"], declared: ["rows"] }), { selected: [], body: { ROWS: [1], Rows: [2] } });
  assert.deepEqual(await scan('{"rows":null,"ROWS":[1]}', { members: ["rows"], declared: ["rows"] }), { selected: [], body: { rows: null, ROWS: [1] } });
  assert.deepEqual(await scan('{"ROWS":[1,2]}', { members: ["rows"] }), { selected: [], body: { ROWS: [1, 2] } });
});

test("a list found under another case is streamed one record at a time, not handed over whole", async () => {
  const { downloads, file } = saved('{"ROWS":[1,2,3],"after":true}');
  const batches = [];
  const body = await scanSavedJson(downloads, file, { members: ["rows"], declared: ["rows", "after"] }, (metadata, values) => {
    assert.deepEqual(metadata, { rows: [], after: true });
    batches.push(values);
  });
  assert.deepEqual(batches, [[1], [2], [3]]);
  assert.deepEqual(body, { rows: [], after: true });
});

test("a collection built without its declared members never falls back to another case", () => {
  assert.equal(itemsOf({ ROWS: [1, 2] }, { members: ["rows"] }), undefined);
  assert.deepEqual(itemsOf({ ROWS: [1, 2] }, { members: ["rows"], declared: ["rows"] }), [1, 2]);
  assert.deepEqual(Object.keys(withItems({ rows: [1], after: true }, { members: ["rows"], declared: ["rows"] }, [2])), ["rows", "after"]);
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
