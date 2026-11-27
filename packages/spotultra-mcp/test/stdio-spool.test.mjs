import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { SpoolingStdioTransport } from "../dist/transports/stdio/transport.js";
import { createSpool, expandSpooled } from "../dist/data/spool.js";

async function spoolIn(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "spotultra-stdio-spool-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, "spotultra-data");
  await mkdir(data);
  return createSpool(join(data, "spool", String(process.pid)));
}

async function settled(events) {
  let seen = -1;
  let quiet = 0;
  while (quiet < 3) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (events.length === seen) quiet += 1;
    else { seen = events.length; quiet = 0; }
  }
}

async function delivered(transport, stdin, chunks, folder) {
  const events = [];
  transport.onmessage = (message) => events.push(["message", message]);
  transport.onerror = (error) => events.push(["error", error.constructor.name]);
  await transport.start();
  for (const chunk of chunks) {
    stdin.write(chunk);
    for (let index = 0; index < 4; index += 1) await tick();
  }
  await settled(events);
  const expanded = [];
  for (const [kind, value] of events) expanded.push([kind, kind === "message" && folder !== undefined ? await expandSpooled(value, folder) : value]);
  return expanded;
}

async function both(t, chunks, settings = { threshold_bytes: 8, chunk_bytes: 5 }) {
  const sdkIn = new PassThrough();
  const sdk = new StdioServerTransport(sdkIn, new PassThrough());
  const before = await delivered(sdk, sdkIn, chunks);
  await sdk.close();
  const spool = await spoolIn(t);
  const ourIn = new PassThrough();
  const ours = new SpoolingStdioTransport(ourIn, new PassThrough(), spool, settings);
  const after = await delivered(ours, ourIn, chunks, spool.folder);
  await ours.close();
  return { before, after, spool };
}

const line = (message) => `${JSON.stringify(message)}\n`;
const request = (id, value) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "echo", arguments: { value } } });
const bytesOf = (...parts) => Buffer.concat(parts.map((part) => Buffer.isBuffer(part) ? part : Buffer.from(part)));

function everySplit(buffer) {
  const splits = [];
  for (let at = 1; at < buffer.length; at += 1) splits.push([buffer.subarray(0, at), buffer.subarray(at)]);
  return splits;
}

test("ordinary small messages, several in one chunk, blank lines and CRLF endings arrive exactly as the SDK reader delivers them", async (t) => {
  const chunks = [bytesOf(line(request(1, "a")), line(request(2, "b")), "\n", `${JSON.stringify(request(3, "c"))}\r\n`, line({ jsonrpc: "2.0", method: "notifications/initialized" }))];
  const { before, after } = await both(t, chunks, { threshold_bytes: 1024, chunk_bytes: 64 });
  assert.equal(before.length, 4);
  assert.deepEqual(after, before);
});

test("malformed lines are skipped and a line that is JSON but not JSON-RPC is reported as an error, in order, exactly as before", async (t) => {
  const chunks = [bytesOf("{not json\n", line({ hello: "world" }), line(request(4, "after")), "[1,2\n", line(request(5, "x".repeat(40))))];
  const { before, after } = await both(t, chunks);
  assert.deepEqual(before.map(([kind]) => kind), ["error", "message", "message"]);
  assert.deepEqual(after, before);
});

test("a message split at every byte arrives exactly as before, with long strings, escapes and surrogate pairs spooled across chunk boundaries", async (t) => {
  const value = `start "quoted" \\ back\nline\ttab é ${"\u{1F600}".repeat(3)} \u0001 end ${"z".repeat(30)}`;
  const message = bytesOf(line(request(6, value)));
  for (const [first, second] of everySplit(message)) {
    const { before, after } = await both(t, [first, second]);
    assert.equal(before.length, 1);
    assert.deepEqual(after, before, `split at ${first.length}`);
  }
});

test("long object keys stay in the message, long values are spooled, and escaped unicode decodes as JSON.parse decodes it", async (t) => {
  const key = "k".repeat(40);
  const text = `{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"echo","arguments":{"${key}":"\\u00e9\\ud83d\\ude00\\u0041${"v".repeat(30)}","short":"s","list":["${"w".repeat(30)}",1,{"${key}":"${"y".repeat(30)}"}]}}}\n`;
  const { before, after, spool } = await both(t, [Buffer.from(text)]);
  assert.equal(before.length, 1);
  assert.deepEqual(after, before);
  assert.equal(Object.hasOwn(after[0][1].params.arguments, key), true);
  await assert.rejects(stat(spool.folder));
});

test("invalid UTF-8 inside a long value is replaced as the SDK reader replaces it", async (t) => {
  const chunks = [bytesOf(`{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"echo","arguments":{"value":"${"a".repeat(20)}`, Buffer.from([0xc3]), `${"b".repeat(20)}`, Buffer.from([0xff, 0xe2, 0x82]), `${"c".repeat(20)}"}}}\n`)];
  const { before, after } = await both(t, chunks);
  assert.equal(before.length, 1);
  assert.deepEqual(after, before);
});

test("a long value with an invalid escape, a raw control character or no closing quote is skipped as a malformed line, and its spooled content is removed", async (t) => {
  const prefix = `{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"echo","arguments":{"value":"${"a".repeat(20)}`;
  for (const broken of [`${prefix}\\q${"b".repeat(20)}"}}}\n`, `${prefix}\u0002${"b".repeat(20)}"}}}\n`, `${prefix}${"b".repeat(20)}\n`, `${prefix}\\u12G4"}}}\n`]) {
    const { before, after, spool } = await both(t, [bytesOf(broken, line(request(10, "next")))]);
    assert.equal(before.length, 1);
    assert.deepEqual(after, before);
    const left = await readdir(spool.folder).catch(() => []);
    assert.deepEqual(left, []);
  }
});

test("a spooled string is written to a file only the user can read and is removed when its request is answered", async (t) => {
  const spool = await spoolIn(t);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const transport = new SpoolingStdioTransport(stdin, stdout, spool, { threshold_bytes: 16, chunk_bytes: 8 });
  const received = [];
  transport.onmessage = (message) => received.push(message);
  await transport.start();
  stdin.write(line(request(11, "p".repeat(100))));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const path = received[0].params.arguments.value;
  assert.equal(join(spool.folder, path.slice(spool.folder.length + 1)), path);
  const facts = await stat(path);
  assert.equal(facts.mode & 0o777, 0o600);
  assert.equal((await stat(spool.folder)).mode & 0o777, 0o700);
  assert.equal(facts.size, 100);
  const lines = [];
  stdout.on("data", (chunk) => lines.push(...chunk.toString().split("\n").filter(Boolean)));
  await transport.send({ jsonrpc: "2.0", id: 11, result: { content: [] } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await assert.rejects(stat(path));
  assert.deepEqual(lines.map((text) => JSON.parse(text).id), [11]);
  await transport.close();
  await assert.rejects(stat(spool.folder));
});

test("a cancelled request's spooled content is removed at the cancellation, and closing mid-line removes the spool folder", async (t) => {
  const spool = await spoolIn(t);
  const stdin = new PassThrough();
  const transport = new SpoolingStdioTransport(stdin, new PassThrough(), spool, { threshold_bytes: 32, chunk_bytes: 8 });
  const received = [];
  transport.onmessage = (message) => received.push(message);
  await transport.start();
  stdin.write(line(request(12, "q".repeat(100))));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const path = received[0].params.arguments.value;
  await stat(path);
  stdin.write(line({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 12 } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await assert.rejects(stat(path));
  stdin.write(`{"jsonrpc":"2.0","id":13,"method":"tools/call","params":{"name":"echo","arguments":{"value":"${"r".repeat(200)}`);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await readdir(spool.folder)).length, 1);
  stdin.end();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await assert.rejects(stat(spool.folder));
  assert.equal(received.length, 2);
});

test("without a data folder nothing is spooled and long strings stay in the message", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "spotultra-stdio-nodata-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const spool = createSpool(join(root, "absent", "spool", String(process.pid)));
  const stdin = new PassThrough();
  const transport = new SpoolingStdioTransport(stdin, new PassThrough(), spool, { threshold_bytes: 16, chunk_bytes: 8 });
  const received = [];
  transport.onmessage = (message) => received.push(message);
  await transport.start();
  stdin.write(line(request(14, "s".repeat(100))));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(received[0].params.arguments.value, "s".repeat(100));
  await transport.close();
});
