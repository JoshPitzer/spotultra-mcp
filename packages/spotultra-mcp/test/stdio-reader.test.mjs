import assert from "node:assert/strict";
import test from "node:test";
import { createLineReader } from "../dist/transports/stdio/reader.js";

function fixture() {
  const writers = [];
  const removed = [];
  const reader = createLineReader({ threshold_bytes: 4, chunk_bytes: 3 }, async () => {
    const writer = {
      path: `spool-${writers.length + 1}`,
      chunks: [], ended: false, discarded: false,
      async write(bytes) { this.chunks.push(Buffer.from(bytes)); },
      async end() { this.ended = true; },
      async discard() { this.discarded = true; },
    };
    writers.push(writer);
    return writer;
  }, async (paths) => { removed.push(...paths); });
  return { reader, writers, removed };
}

test("the reader returns spool paths in value order and flushes split escapes and surrogate pairs in bounded writes", async () => {
  const wire = Buffer.from('["four","abcde\\ud83d\\ude00\\n\\ufeff","second long value"]\r\n');
  for (let split = 0; split <= wire.length; split += 1) {
    const { reader, writers, removed } = fixture();
    const lines = [...await reader.push(wire.subarray(0, split)), ...await reader.push(wire.subarray(split))];
    assert.deepEqual(lines, [{ text: '["four","spool-1","spool-2"]', spooled: ["spool-1", "spool-2"], valid: true }], `split ${split}`);
    assert.deepEqual(writers.map((writer) => Buffer.concat(writer.chunks).toString()), ["abcde😀\n\ufeff", "second long value"]);
    assert.ok(writers.every((writer) => writer.ended && !writer.discarded));
    assert.ok(writers.every((writer) => writer.chunks.every((chunk) => chunk.length <= 3)));
    assert.deepEqual(removed, []);
    await reader.clear();
    assert.deepEqual(removed, [], "returned paths belong to the caller");
  }
});

test("an unfinished malformed string is discarded while completed paths are returned and the next line starts fresh", async () => {
  const wire = Buffer.from('["completed","unfinished\\u12"4tail\n["ok"]\n');
  for (let split = 0; split <= wire.length; split += 1) {
    const { reader, writers, removed } = fixture();
    const lines = [...await reader.push(wire.subarray(0, split)), ...await reader.push(wire.subarray(split))];
    assert.deepEqual(lines, [
      { text: '["spool-1",', spooled: ["spool-1"], valid: false },
      { text: '["ok"]', spooled: [], valid: true },
    ], `split ${split}`);
    assert.equal(writers[0].ended, true);
    assert.equal(writers[0].discarded, false);
    assert.equal(writers[1].ended, false);
    assert.equal(writers[1].discarded, true);
    assert.deepEqual(removed, []);
  }
});
