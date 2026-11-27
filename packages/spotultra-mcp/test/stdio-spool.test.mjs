import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { SpoolingStdioTransport } from "../dist/transports/stdio/transport.js";
import { createSpool } from "../dist/data/spool.js";

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const gatewayTool = settings.tool.name;

async function spoolIn(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "spotultra-stdio-spool-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, "spotultra-data");
  await mkdir(data);
  return createSpool(join(data, "spool", String(process.pid)), 1024);
}

function expanded(value, folder) {
  if (typeof value === "string") return folder !== undefined && dirname(value) === folder ? readFileSync(value, "utf8") : value;
  if (Array.isArray(value)) return value.map((entry) => expanded(entry, folder));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, expanded(entry, folder)]));
  return value;
}

async function delivered(transport, stdin, chunks, folder) {
  const events = [];
  const closed = new Promise((resolve) => { transport.onclose = resolve; });
  transport.onmessage = (message) => events.push(["message", expanded(message, folder)]);
  transport.onerror = (error) => events.push(["error", error.constructor.name]);
  await transport.start();
  for (const chunk of chunks) stdin.write(chunk);
  stdin.end();
  await closed;
  return events;
}

async function both(t, chunks, reader = { threshold_bytes: 8, chunk_bytes: 5 }) {
  const sdkIn = new PassThrough();
  const before = await delivered(new StdioServerTransport(sdkIn, new PassThrough()), sdkIn, chunks);
  const spool = await spoolIn(t);
  const ourIn = new PassThrough();
  const seen = [];
  const original = spool.open.bind(spool);
  spool.open = async () => { const writer = await original(); if (writer !== undefined) seen.push(writer.path); return writer; };
  const after = await delivered(new SpoolingStdioTransport(ourIn, new PassThrough(), spool, reader, gatewayTool), ourIn, chunks, spool.folder);
  return { before, after, spool, seen };
}

const line = (message) => `${JSON.stringify(message)}\n`;
const request = (id, value) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "echo", arguments: { value } } });
const gatewayCall = (id, value) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: gatewayTool, arguments: { mode: "call", arguments: { value } } } });
const bytesOf = (...parts) => Buffer.concat(parts.map((part) => Buffer.isBuffer(part) ? part : Buffer.from(part)));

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

test("a message split at every byte arrives exactly as before, with long strings, escapes, surrogate pairs and byte-order marks spooled across chunk boundaries", async (t) => {
  const value = `\u{FEFF}start "quoted" \\ back\nline\ttab \u{FEFF}é ${"\u{1F600}".repeat(3)} \u0001 end ${"z".repeat(30)}`;
  for (const message of [request(6, value), gatewayCall(6, value)]) {
    const bytes = bytesOf(line(message));
    for (let at = 1; at < bytes.length; at += 1) {
      const { before, after } = await both(t, [bytes.subarray(0, at), bytes.subarray(at)]);
      assert.equal(before.length, 1);
      assert.deepEqual(after, before, `split at ${at}`);
    }
  }
});

test("a byte-order mark at the start of a long value, after an escape and in the middle is kept, in the spool file and in the message", async (t) => {
  const values = [`\u{FEFF}${"a".repeat(40)}`, `${"a".repeat(20)}\n\u{FEFF}${"b".repeat(20)}`, `${"a".repeat(20)}\u{FEFF}${"b".repeat(20)}`];
  for (const value of values) {
    for (const text of [line(gatewayCall(7, value)), `{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"${gatewayTool}","arguments":{"mode":"call","arguments":{"value":"${JSON.stringify(value).slice(1, -1).replace("\u{FEFF}", "\\ufeff")}"}}}}\n`]) {
      const { before, after, seen } = await both(t, [Buffer.from(text)], { threshold_bytes: 32, chunk_bytes: 5 });
      assert.deepEqual(after, before);
      assert.equal(before[0][1].params.arguments.arguments.value, value);
      assert.equal(seen.length, 1);
    }
  }
});

test("long object keys stay in the message, long values are spooled, and escaped unicode decodes as JSON.parse decodes it", async (t) => {
  const key = "k".repeat(40);
  const text = `{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"${gatewayTool}","arguments":{"arguments":{"${key}":"\\u00e9\\ud83d\\ude00\\u0041${"v".repeat(30)}","short":"s","list":["${"w".repeat(30)}",1,{"${key}":"${"y".repeat(30)}"}]}}}}\n`;
  const { before, after, spool } = await both(t, [Buffer.from(text)]);
  assert.equal(before.length, 1);
  assert.deepEqual(after, before);
  assert.equal(Object.hasOwn(after[0][1].params.arguments.arguments, key), true);
  await assert.rejects(stat(spool.folder));
});

const escapedUnits = (value) => Array.from({ length: value.length }, (_, at) => `\\u${value.charCodeAt(at).toString(16).padStart(4, "0")}`).join("");
const gatewayText = (id, spelled) => `{"jsonrpc":"2.0","id":${id},"method":"tools/call","params":{"name":"${gatewayTool}","arguments":{"mode":"call","arguments":{"value":"${spelled}"}}}}\n`;

test("a value is spooled by the size of its decoded text, never by the length of its escapes, at every split position", async (t) => {
  const reader = { threshold_bytes: 32, chunk_bytes: 5 };
  const cases = [
    ["a".repeat(32), false],
    ["a".repeat(33), true],
    ["é".repeat(16), false],
    ["é".repeat(17), true],
    ["漢".repeat(10) + "aa", false],
    ["漢".repeat(11), true],
    ["\u{1F600}".repeat(8), false],
    ["\u{1F600}".repeat(8) + "a", true],
    [`\n\t"${"a".repeat(29)}`, false],
  ];
  for (const [value, spooled] of cases) {
    assert.equal(Buffer.byteLength(value) > reader.threshold_bytes, spooled);
    for (const spelled of [JSON.stringify(value).slice(1, -1), escapedUnits(value)]) {
      const bytes = Buffer.from(gatewayText(11, spelled));
      for (let at = 1; at < bytes.length; at += 7) {
        const { before, after, seen } = await both(t, [bytes.subarray(0, at), bytes.subarray(at)], reader);
        assert.deepEqual(after, before, `${value.slice(0, 4)} split at ${at}`);
        assert.equal(seen.length, spooled ? 1 : 0, `${value.slice(0, 4)} ${spelled.slice(0, 12)} split at ${at}`);
      }
    }
  }
});

test("a lone surrogate escape counts as the three bytes it is written as, and a pair as four", async (t) => {
  const reader = { threshold_bytes: 32, chunk_bytes: 5 };
  for (const [spelled, spooled] of [[`\\ud83d${"a".repeat(29)}`, false], [`\\ud83d${"a".repeat(30)}`, true], [`\\ude00${"a".repeat(29)}`, false], [`\\ud83d\\ude00${"a".repeat(28)}`, false], [`\\ud83d\\ude00${"a".repeat(29)}`, true]]) {
    const { seen } = await both(t, [Buffer.from(gatewayText(12, spelled))], reader);
    assert.equal(seen.length, spooled ? 1 : 0, spelled.slice(0, 16));
  }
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
    const { before, after, seen } = await both(t, [bytesOf(broken, line(request(10, "next")))]);
    assert.equal(before.length, 1);
    assert.deepEqual(after, before);
    assert.ok(seen.length > 0);
    for (const path of seen) await assert.rejects(stat(path));
  }
});

test("a long value outside the gateway's call arguments reaches the message as its text, and only the gateway's call arguments carry a spool path", async (t) => {
  const spool = await spoolIn(t);
  const stdin = new PassThrough();
  const transport = new SpoolingStdioTransport(stdin, new PassThrough(), spool, { threshold_bytes: 32, chunk_bytes: 8 }, gatewayTool);
  const received = [];
  const arrived = (count) => new Promise((resolve) => { const check = () => received.length >= count ? resolve() : setImmediate(check); check(); });
  transport.onmessage = (message) => received.push(message);
  await transport.start();
  const long = "t".repeat(100);
  stdin.write(line({ jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "spotultra_instructions", arguments: { topic: long } } }));
  stdin.write(line({ jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: gatewayTool, arguments: { mode: "search", query: long } } }));
  stdin.write(line({ jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: gatewayTool, arguments: { mode: "call", arguments: { value: long } } } }));
  await arrived(3);
  assert.equal(received[0].params.arguments.topic, long);
  assert.equal(received[1].params.arguments.query, long);
  const path = received[2].params.arguments.arguments.value;
  assert.equal(dirname(path), spool.folder);
  assert.equal(await readFile(path, "utf8"), long);
  assert.equal(spool.facts(path)?.characters, 100);
  assert.deepEqual(await readdir(spool.folder), [path.slice(spool.folder.length + 1)]);
  await transport.close();
});

test("a spooled string is written to a file only the user can read and is removed before its request's answer is written", async (t) => {
  const spool = await spoolIn(t);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const transport = new SpoolingStdioTransport(stdin, stdout, spool, { threshold_bytes: 16, chunk_bytes: 8 }, gatewayTool);
  const received = [];
  const first = new Promise((resolve) => { transport.onmessage = (message) => { received.push(message); resolve(); }; });
  await transport.start();
  stdin.write(line(gatewayCall(11, "p".repeat(100))));
  await first;
  const path = received[0].params.arguments.arguments.value;
  const facts = await stat(path);
  assert.equal(facts.mode & 0o777, 0o600);
  assert.equal((await stat(spool.folder)).mode & 0o777, 0o700);
  assert.equal(facts.size, 100);
  const written = new Promise((resolve) => stdout.once("data", resolve));
  const sending = transport.send({ jsonrpc: "2.0", id: 11, result: { content: [] } });
  await written;
  await assert.rejects(stat(path));
  await sending;
  assert.equal(spool.facts(path), undefined);
  await transport.close();
  await assert.rejects(stat(spool.folder));
});

test("a cancelled request's spooled content is removed at the cancellation, and the input ending mid-line removes the spool folder", async (t) => {
  const spool = await spoolIn(t);
  const stdin = new PassThrough();
  const transport = new SpoolingStdioTransport(stdin, new PassThrough(), spool, { threshold_bytes: 32, chunk_bytes: 8 }, gatewayTool);
  const received = [];
  const closed = new Promise((resolve) => { transport.onclose = resolve; });
  const arrived = (count) => new Promise((resolve) => { const check = () => received.length >= count ? resolve() : setImmediate(check); check(); });
  transport.onmessage = (message) => received.push(message);
  await transport.start();
  stdin.write(line(gatewayCall(12, "q".repeat(100))));
  await arrived(1);
  const path = received[0].params.arguments.arguments.value;
  await stat(path);
  stdin.write(line({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 12 } }));
  await arrived(2);
  await assert.rejects(stat(path));
  stdin.write(`{"jsonrpc":"2.0","id":13,"method":"tools/call","params":{"name":"${gatewayTool}","arguments":{"mode":"call","arguments":{"value":"${"r".repeat(200)}`);
  stdin.end();
  await closed;
  await assert.rejects(stat(spool.folder));
  assert.equal(received.length, 2);
});

test("without a data folder nothing is spooled and long strings stay in the message", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "spotultra-stdio-nodata-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const spool = createSpool(join(root, "absent", "spool", String(process.pid)), 1024);
  const stdin = new PassThrough();
  const events = await delivered(new SpoolingStdioTransport(stdin, new PassThrough(), spool, { threshold_bytes: 16, chunk_bytes: 8 }, gatewayTool), stdin, [line(gatewayCall(14, "s".repeat(100)))]);
  assert.equal(events[0][1].params.arguments.arguments.value, "s".repeat(100));
});
