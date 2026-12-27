import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { fileValues, spoolValues } from "../dist/src/execution/executor/files.js";
import { shared } from "../dist/src/shared/config.js";
import { ApiOperationsError } from "../dist/src/shared/errors.js";
import files from "../config/execution/files.json" with { type: "json" };
import sql from "../config/requests/sql-token.json" with { type: "json" };

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const operation = { entry: { id: "fixture" }, contract: { body: { wireFormat: "json" } } };
const source = (bytes) => ({ location: "/fixture", path: "fixture.txt", bytes: bytes.length, revision: "one" });
const single = (map) => [...map.values()][0];

function reader(bytes, chunks) {
  const file = source(bytes);
  const reads = [];
  return {
    file, reads,
    async find() { return file; },
    async *chunks(location, signal, offset, revision) {
      reads.push({ location, offset, revision });
      let at = offset ?? 0;
      for (const size of chunks) {
        if (at === bytes.length) break;
        yield bytes.subarray(at, at + size);
        at += size;
      }
      if (at < bytes.length) yield bytes.subarray(at);
    },
  };
}

const parts = (files) => ({ input: { files, encodings: () => [] } });
const resolve = (input, review) => fileValues(input, operation, { "body:text": { file: "fixture.txt" } }, {}, review);

test("review resumes a partial authentication block with identical byte counts, hashes and escaped wire size, then reuses the ready result", async () => {
  const bytes = Buffer.from("x".repeat(files.authentication_block_bytes - 1) + "😀\"\nend");
  const input = reader(bytes, [files.authentication_block_bytes + 2]);
  let checks = 0;
  const request = { signal: new AbortController().signal, authenticateBlocks: true, withinBudget: () => ++checks < 4 };
  const review = { request, preparation: new Map() };
  await assert.rejects(resolve(parts(input), review), { code: "operation_timeout_or_cancelled" });
  request.withinBudget = () => true;
  const result = await resolve(parts(input), review);
  const held = single(result.held);
  assert.equal(held.bytes, bytes.length);
  assert.equal(held.sha256, hash(bytes));
  assert.equal(held.wire_bytes, Buffer.byteLength(JSON.stringify(bytes.toString()).slice(1, -1)));
  assert.deepEqual(held.block_sha256, [hash(bytes.subarray(0, files.authentication_block_bytes)), hash(bytes.subarray(files.authentication_block_bytes))]);
  assert.deepEqual(input.reads.map(({ offset, revision }) => [offset, revision]), [[0, "one"], [files.authentication_block_bytes + 2, "one"]]);
  assert.deepEqual(single(result.shown), { file: "fixture.txt", bytes: bytes.length, sha256: hash(bytes), file_bytes: bytes.length, file_sha256: hash(bytes) });
  const again = await resolve(parts(input), review);
  assert.equal(single(again.held), held);
  assert.equal(input.reads.length, 2);
});

test("review refuses changed identity, excess bytes, missing final bytes, final revision changes and exhausted or aborted budgets", async () => {
  for (const change of ["identity", "excess", "short", "revision", "budget", "abort"]) {
    const bytes = Buffer.from("hello");
    const input = reader(bytes, [2]);
    const controller = new AbortController();
    const review = { request: { signal: controller.signal, withinBudget: () => change !== "budget" }, preparation: new Map() };
    if (change === "identity") {
      await resolve(parts(input), review);
      input.find = async () => ({ ...input.file, revision: "two" });
    }
    if (change === "excess") input.file.bytes -= 1;
    if (change === "short") input.file.bytes += 1;
    if (change === "revision") {
      let finds = 0;
      input.find = async () => ({ ...input.file, revision: finds++ === 0 ? "one" : "two" });
    }
    if (change === "abort") controller.abort(new Error("cancelled"));
    await assert.rejects(resolve(parts(input), review), change === "budget" ? { code: "operation_timeout_or_cancelled" } : change === "abort" ? /cancelled/u : { code: "file_changed" });
  }
});

test("a file for a list is read at the revision it was found at, takes fill values before it is parsed, and is refused when it changed or lacks a text to fill", async () => {
  const listed = { ...operation, contract: { body: { members: [{ name: "list", type: "array", required: true, items: { type: "integer" } }] } } };
  const input = reader(Buffer.from("[1, SECOND]"), [6]);
  const read = (fill) => fileValues(parts(input), listed, { "body:list": { file: "fixture.txt", fill } }, {});
  const result = await read({ SECOND: "2" });
  assert.deepEqual(result.values, { "body:list": [1, 2] });
  assert.deepEqual([result.held.size, result.shown.size], [0, 0]);
  assert.deepEqual(input.reads.map(({ revision }) => revision), ["one"]);
  await assert.rejects(read({ SECOND: "2", THIRD: "3" }), (error) => error.details.message === files.messages.fill_absent && error.details.absent.join() === "THIRD");
  input.chunks = async function* () { throw new ApiOperationsError(shared.codes.file_changed, "changed"); };
  await assert.rejects(read({ SECOND: "2" }), { code: "file_changed" });
});

function spooled(bytes, chunks) {
  const input = reader(bytes, chunks);
  const released = [];
  const spool = {
    files: input, sha256: () => hash(bytes), spooled: (value) => value === "token",
    claim: async () => input.file, release: async (location) => { released.push(location); },
  };
  return { input: { ...parts(input).input, spool }, released, spool };
}

test("spooled text counts UTF-16 units and nonoverlapping placeholders across one-byte reads and preserves encoded accounting", async () => {
  const text = `😀é\"\n${sql.placeholder}${sql.placeholder}tail`;
  const bytes = Buffer.from(text);
  const input = spooled(bytes, Array(bytes.length).fill(1));
  const result = await spoolValues(input, operation, { "body:text": "token" });
  const held = single(result.held);
  assert.equal(held.characters, text.length);
  assert.equal(held.placeholders, 2);
  assert.equal(held.wire_bytes, Buffer.byteLength(JSON.stringify(text).slice(1, -1)));
  assert.equal(held.sha256, hash(bytes));
  assert.equal(held.spooled, true);
  assert.deepEqual(input.released, []);
});

test("spool failures release both the failed claim and previously held files, preserving the original error", async () => {
  const input = spooled(Buffer.from("valid"), [1]);
  let claims = 0;
  input.spool.claim = async () => ({ ...source(Buffer.from("valid")), location: `/fixture/${++claims}` });
  input.spool.files.chunks = async function* (location) {
    if (location.endsWith("2")) throw new Error("read failed");
    yield Buffer.from("valid");
  };
  await assert.rejects(spoolValues(input, operation, { "body:text": ["token", "token"] }), { code: "file_reference_invalid" });
  assert.deepEqual(input.released, ["/fixture/2", "/fixture/1"]);
});
