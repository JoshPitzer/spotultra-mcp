import { gatewayMessageProcessor } from "../dist/server/process-message.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createLineReader } from "../dist/transports/stdio/reader.js";
import { SpoolingStdioTransport } from "../dist/transports/stdio/transport.js";
import { createSpool, expandSpooled } from "../dist/data/spool.js";
import { directoryIdentity } from "../dist/data/spool-directory.js";
import { loadConfiguration } from "../dist/configuration/load.js";
import { createGatewayServer } from "../dist/server/create-server.js";
import { callServices } from "../dist/transports/stdio/serve.js";
import { apiOperationsServer } from "@spotultra/server-api-operations";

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
  const after = await delivered(new SpoolingStdioTransport(ourIn, new PassThrough(), spool, reader, gatewayMessageProcessor(spool, gatewayTool)), ourIn, chunks, spool.folder);
  return { before, after, spool, seen };
}

const line = (message) => `${JSON.stringify(message)}\n`;
const request = (id, value) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "echo", arguments: { value } } });
const gatewayCall = (id, value) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: gatewayTool, arguments: { arguments: { value } } } });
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
    for (const text of [line(gatewayCall(7, value)), `{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"${gatewayTool}","arguments":{"arguments":{"value":"${JSON.stringify(value).slice(1, -1).replace("\u{FEFF}", "\\ufeff")}"}}}}\n`]) {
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
const gatewayText = (id, spelled) => `{"jsonrpc":"2.0","id":${id},"method":"tools/call","params":{"name":"${gatewayTool}","arguments":{"arguments":{"value":"${spelled}"}}}}\n`;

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

test("a long value outside the gateway's call arguments reaches the message as its text, and only the gateway's call arguments carry a spool path, known only inside its own call", async (t) => {
  const spool = await spoolIn(t);
  const stdin = new PassThrough();
  const transport = new SpoolingStdioTransport(stdin, new PassThrough(), spool, { threshold_bytes: 32, chunk_bytes: 8 }, gatewayMessageProcessor(spool, gatewayTool));
  const received = [];
  const arrived = (count) => new Promise((resolve) => { const check = () => received.length >= count ? resolve() : setImmediate(check); check(); });
  transport.onmessage = (message) => received.push({ message, scope: spool.current() });
  await transport.start();
  const long = "t".repeat(100);
  stdin.write(line({ jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "spotultra_status", arguments: { topics: [long] } } }));
  stdin.write(line({ jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: gatewayTool, arguments: { tool: long } } }));
  stdin.write(line({ jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: gatewayTool, arguments: { arguments: { value: long } } } }));
  await arrived(3);
  assert.equal(received[0].message.params.arguments.topics[0], long);
  assert.equal(received[1].message.params.arguments.tool, long);
  assert.equal(received[0].scope, undefined);
  const path = received[2].message.params.arguments.arguments.value;
  assert.equal(dirname(path), spool.folder);
  assert.equal(await readFile(path, "utf8"), long);
  assert.equal(spool.within(received[2].scope, () => spool.facts(path))?.characters, 100);
  assert.equal(spool.facts(path), undefined);
  assert.equal(spool.within(received[1].scope, () => spool.facts(path)), undefined);
  assert.deepEqual(await readdir(spool.folder), [path.slice(spool.folder.length + 1)]);
  await transport.close();
});

test("a spooled string is written to a file only the user can read and is removed when its own call's answer is written, never by another call's answer with the same id", async (t) => {
  const spool = await spoolIn(t);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdout.resume();
  const transport = new SpoolingStdioTransport(stdin, stdout, spool, { threshold_bytes: 16, chunk_bytes: 8 }, gatewayMessageProcessor(spool, gatewayTool));
  const received = [];
  const arrived = (count) => new Promise((resolve) => { const check = () => received.length >= count ? resolve() : setImmediate(check); check(); });
  transport.onmessage = (message) => received.push({ message, scope: spool.current() });
  await transport.start();
  stdin.write(line(gatewayCall(11, "p".repeat(100))));
  stdin.write(line(gatewayCall(11, "q".repeat(100))));
  await arrived(2);
  const [first, second] = received.map(({ message }) => message.params.arguments.arguments.value);
  const facts = await stat(first);
  if (process.platform !== "win32") {
    assert.equal(facts.mode & 0o777, 0o600);
    assert.equal((await stat(spool.folder)).mode & 0o777, 0o700);
  }
  assert.equal(facts.size, 100);
  const answer = { jsonrpc: "2.0", id: 11, result: { content: [] } };
  await transport.send(answer);
  await stat(first);
  await spool.within(received[1].scope, () => transport.send(answer));
  await assert.rejects(stat(second));
  assert.equal(await spool.within(received[0].scope, () => expandSpooled(first, spool)), "p".repeat(100));
  await spool.within(received[0].scope, () => transport.send(answer));
  await assert.rejects(stat(first));
  await assert.rejects(spool.within(received[0].scope, () => expandSpooled({ value: first }, spool)), (error) => error.code === "spooled_missing");
  assert.throws(() => spool.within(received[0].scope, () => spool.read(first)), (error) => error.code === "spooled_missing");
  await transport.close();
  await assert.rejects(stat(spool.folder));
});

test("a cancellation releases nothing while its call runs; the content goes when the call ends, and the input ending mid-line removes the spool folder", async (t) => {
  const spool = await spoolIn(t);
  const stdin = new PassThrough();
  const transport = new SpoolingStdioTransport(stdin, new PassThrough(), spool, { threshold_bytes: 32, chunk_bytes: 8 }, gatewayMessageProcessor(spool, gatewayTool));
  const received = [];
  const closed = new Promise((resolve) => { transport.onclose = resolve; });
  const arrived = (count) => new Promise((resolve) => { const check = () => received.length >= count ? resolve() : setImmediate(check); check(); });
  transport.onmessage = (message) => received.push({ message, scope: spool.current() });
  await transport.start();
  stdin.write(line(gatewayCall(12, "q".repeat(100))));
  stdin.write(line({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 12 } }));
  await arrived(2);
  const path = received[0].message.params.arguments.arguments.value;
  assert.equal(await spool.within(received[0].scope, () => expandSpooled(path, spool)), "q".repeat(100));
  await spool.settle(received[0].scope);
  await assert.rejects(stat(path));
  stdin.write(`{"jsonrpc":"2.0","id":13,"method":"tools/call","params":{"name":"${gatewayTool}","arguments":{"arguments":{"value":"${"r".repeat(200)}`);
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
  const events = await delivered(new SpoolingStdioTransport(stdin, new PassThrough(), spool, { threshold_bytes: 16, chunk_bytes: 8 }, gatewayMessageProcessor(spool, gatewayTool)), stdin, [line(gatewayCall(14, "s".repeat(100)))]);
  assert.equal(events[0][1].params.arguments.arguments.value, "s".repeat(100));
});

async function gatedGateway(t) {
  const spool = await spoolIn(t);
  const home = await realpath(await mkdtemp(join(tmpdir(), "spotultra-stdio-calls-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const configuration = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, { home: join(home, "state"), profile: join(home, "profile.json") });
  const calls = [];
  const gateway = {
    async execute(request, signal) {
      const call = { request, signal };
      const opened = new Promise((resolve) => { call.open = resolve; });
      calls.push(call);
      await opened;
      call.content = await expandSpooled(request.arguments, spool).catch((error) => ({ refused: error.code }));
      return { isError: false, content: [{ type: "text", text: JSON.stringify(call.content) }] };
    },
  };
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const replies = [];
  let rest = "";
  stdout.on("data", (chunk) => {
    rest += chunk.toString("utf8");
    for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n")) {
      replies.push(JSON.parse(rest.slice(0, at)));
      rest = rest.slice(at + 1);
    }
  });
  const server = createGatewayServer(configuration, gateway, { ...callServices(spool), dimensions_schema: apiOperationsServer.searchSchema().properties[apiOperationsServer.search_tool.dimensions_argument], compactSearch: apiOperationsServer.compactSearch, instructions: configuration.instructions, exposed_tools: [], status: async () => ({}) });
  await server.connect(new SpoolingStdioTransport(stdin, stdout, spool, { threshold_bytes: 32, chunk_bytes: 8 }, gatewayMessageProcessor(spool, gatewayTool)));
  t.after(() => server.close());
  const until = (condition) => new Promise((resolve) => { const check = () => condition() ? resolve() : setImmediate(check); check(); });
  stdin.write(line({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stdio-calls", version: "0.0.0" } } }));
  await until(() => replies.length === 1);
  stdin.write(line({ jsonrpc: "2.0", method: "notifications/initialized" }));
  const call = (id, value) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: gatewayTool, arguments: { server_id: "spotultra/api-operations", tool: "operation_compose", arguments: { value } } } });
  return { spool, calls, replies, stdin, until, call };
}

test("a call whose JSON-RPC id another call reuses while it runs keeps its spooled content until it ends, and then reads the content, never its path", async (t) => {
  const { spool, calls, replies, stdin, until, call } = await gatedGateway(t);
  const long = "a".repeat(100);
  stdin.write(line(call(5, long)));
  await until(() => calls.length === 1);
  const path = calls[0].request.arguments.value;
  assert.equal(dirname(path), spool.folder);
  stdin.write(line(call(5, "small")));
  await until(() => calls.length === 2);
  calls[1].open();
  await until(() => replies.length === 2);
  assert.equal(replies[1].id, 5);
  assert.equal(await readFile(path, "utf8"), long);
  calls[0].open();
  await until(() => replies.length === 3);
  assert.deepEqual(JSON.parse(replies[2].result.content[0].text), { value: long });
  await assert.rejects(stat(path));
  assert.deepEqual(await readdir(spool.folder), []);
});

test("a cancellation that arrives before its call reads its spooled content takes nothing from under it: the call reads the content, answers nothing, and its file goes when it ends", async (t) => {
  const { spool, calls, replies, stdin, until, call } = await gatedGateway(t);
  const long = "b".repeat(100);
  stdin.write(line(call(6, long)) + line({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 6 } }));
  await until(() => calls.length === 1 && calls[0].signal.aborted);
  const path = calls[0].request.arguments.value;
  assert.equal(await readFile(path, "utf8"), long);
  calls[0].open();
  await until(() => calls[0].content !== undefined);
  assert.deepEqual(calls[0].content, { value: long });
  await until(() => readdirSync(spool.folder).length === 0);
  assert.equal(replies.length, 1);
});

test("a spool path that no call of this process issued is an ordinary string, inside a call and outside one", async (t) => {
  const { spool, calls, stdin, until, call } = await gatedGateway(t);
  stdin.write(line(call(7, "c".repeat(100))));
  await until(() => calls.length === 1);
  const issued = calls[0].request.arguments.value;
  stdin.write(line(call(8, issued)));
  await until(() => calls.length === 2);
  calls[1].open();
  await until(() => calls[1].content !== undefined);
  assert.deepEqual(calls[1].content, { value: issued });
  calls[0].open();
  await until(() => calls[0].content !== undefined);
  assert.deepEqual(calls[0].content, { value: "c".repeat(100) });
  assert.equal(spool.facts(issued), undefined);
});

test("a spool folder that is not a private real folder of this user is not used: nothing is spooled into a folder left open to others (Unix) or reached through a link or junction (every platform)", async (t) => {
  const openToOthers = (folder) => mkdir(folder, { recursive: true, mode: 0o777 }).then(() => chmod(folder, 0o777));
  const throughLink = async (folder) => { const elsewhere = await mkdtemp(join(tmpdir(), "spotultra-elsewhere-")); t.after(() => rm(elsewhere, { recursive: true, force: true })); await mkdir(dirname(folder), { recursive: true, mode: 0o700 }); await symlink(elsewhere, folder, "junction"); await writeFile(`${folder}.identity`, await directoryIdentity(folder), { mode: 0o600 }); };
  for (const prepare of process.platform === "win32" ? [throughLink] : [openToOthers, throughLink]) {
    const spool = await spoolIn(t);
    await prepare(spool.folder);
    assert.equal(await spool.open(), undefined);
  }
  const spool = await spoolIn(t);
  const writer = await spool.open();
  assert.notEqual(writer, undefined, "a fresh data home must spool on every platform; if this fails, see src/data/spool-directory.ts");
  if (process.platform !== "win32") assert.equal((await lstat(spool.folder)).mode & 0o777, 0o700);
  await writer.discard();
});

test("a reader recovers from an interrupted batch and releases the unfinished batch's writers", async () => {
  const active = new Set();
  let opened = 0;
  const reader = createLineReader({ threshold_bytes: 2, chunk_bytes: 2 }, async () => {
    const path = String(++opened);
    active.add(path);
    return {
      path,
      async write() { if (opened === 3) throw new Error("fixture write interrupted"); },
      async end() {},
      async discard() { active.delete(path); },
    };
  }, async (paths) => { for (const path of paths) active.delete(path); });
  await assert.rejects(reader.push(Buffer.from('["first"]\n["second","third"]\n')), /fixture write interrupted/);
  assert.equal(active.size, 0);
  const [line] = await reader.push(Buffer.from('["ok"]\n'));
  assert.deepEqual(JSON.parse(line.text), ["ok"]);
});

test("clearing the reader closes its active writer when removal reports an I/O error", async () => {
  let discarded = false;
  const reader = createLineReader({ threshold_bytes: 2, chunk_bytes: 2 }, async () => ({
    path: "fixture", async write() {}, async end() {}, async discard() { discarded = true; },
  }), async () => { throw new Error("fixture cleanup interrupted"); });
  await reader.push(Buffer.from('["first","unfinished'));
  await assert.rejects(reader.clear(), /fixture cleanup interrupted/);
  assert.equal(discarded, true);
});

test("ticket disposal and cancellation release files through the same spool owner", async (t) => {
  const spool = await spoolIn(t);
  for (const delivered of [true, false]) {
    const writer = await spool.open();
    await writer.write(Buffer.from("ordinary content"));
    await writer.end();
    const scope = spool.scope(1, [writer.path]);
    const location = await spool.within(scope, () => spool.claim(writer.path));
    assert.equal(await readFile(location, "utf8"), "ordinary content");
    assert.equal(spool.owns(location), true);
    if (delivered) await spool.within(scope, () => spool.prepared(new AbortController().signal));
    await spool.settle(scope, delivered);
    assert.equal(spool.owns(location), delivered);
    if (delivered) await spool.release(location);
    assert.equal(spool.owns(location), false);
    assert.deepEqual(await readdir(dirname(location)), []);
  }
  await spool.close();
});


test("a completed writer transfers exact multibyte facts to one scope and rejects changed content", async (t) => {
  const spool = await spoolIn(t);
  const writer = await spool.open();
  const text = "\u{FEFF}é漢\u{1F600}";
  const bytes = Buffer.from(text);
  for (const byte of bytes) await writer.write(Uint8Array.of(byte));
  assert.equal(spool.scope(1, [writer.path]).entries.size, 0);
  await writer.end();
  const scope = spool.scope(1, [writer.path]);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  assert.deepEqual(scope.entries.get(writer.path), { characters: 4, bytes: bytes.length, sha256 });
  assert.equal(spool.digest(text), sha256);
  assert.equal(spool.scope(1, [writer.path]).entries.size, 0);
  assert.equal(spool.within(scope, () => spool.read(writer.path)), text);
  await writeFile(writer.path, Buffer.alloc(bytes.length, 97));
  assert.throws(() => spool.within(scope, () => spool.read(writer.path)), (error) => error.code === "spooled_missing");
  await assert.rejects(spool.within(scope, () => expandSpooled(writer.path, spool)), (error) => error.code === "spooled_missing");
  await spool.close();
});

test("cancelling a prepared call releases its claimed file and removes its scope", async (t) => {
  const spool = await spoolIn(t);
  const writer = await spool.open();
  await writer.write(Buffer.from("claimed content"));
  await writer.end();
  const scope = spool.scope(1, [writer.path]);
  const location = await spool.within(scope, () => spool.claim(writer.path));
  const controller = new AbortController();
  await spool.within(scope, () => spool.prepared(controller.signal));
  controller.abort();
  await t.waitFor(() => assert.equal(spool.owns(location), false));
  assert.equal(spool.find(scope.id), undefined);
  await assert.rejects(stat(location));
  assert.equal(await spool.within(scope, () => spool.claim(writer.path)), undefined);
  await spool.close();
});

test("disconnecting stdio removes a prepared call's owned file before any reply is delivered", async (t) => {
  const spool = await spoolIn(t);
  const stdin = new PassThrough();
  const transport = new SpoolingStdioTransport(stdin, new PassThrough(), spool, { threshold_bytes: 16, chunk_bytes: 8 }, gatewayMessageProcessor(spool, gatewayTool));
  let received;
  const arrived = new Promise((resolve) => {
    transport.onmessage = (message) => { received = { message, scope: spool.current() }; resolve(); };
  });
  const closed = new Promise((resolve) => { transport.onclose = resolve; });
  await transport.start();
  stdin.write(line(gatewayCall(1, "d".repeat(100))));
  await arrived;
  const path = received.message.params.arguments.arguments.value;
  const location = await spool.within(received.scope, () => spool.claim(path));
  await spool.within(received.scope, () => spool.prepared(new AbortController().signal));
  assert.equal(spool.owns(location), true);
  stdin.end();
  await closed;
  assert.equal(spool.owns(location), false);
  assert.equal(spool.find(received.scope.id), undefined);
  await assert.rejects(stat(location));
  await assert.rejects(stat(spool.folder));
});
