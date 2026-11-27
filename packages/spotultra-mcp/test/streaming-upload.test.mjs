import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

const tenant = "00000000-0000-4000-8000-0000000000aa";
mock.module("@spotultra/authentication", {
  namedExports: {
    createAuthentication: () => ({
      status: async () => ({}),
      context: async () => ({ tenant_id: tenant, account_id: "tester" }),
      acquire: async () => "test-token",
      granted: async () => undefined,
      optional: async () => ({}),
    }),
    createApplicationAuthentication: () => ({ context: () => undefined, acquire: async () => { throw new Error("no application identity"); } }),
  },
});

const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
const { loadConfiguration } = await import("../dist/configuration/load.js");
const { createApplication } = await import("../dist/composition/application.js");
const { createGatewayServer } = await import("../dist/server/create-server.js");
const { SpoolingStdioTransport } = await import("../dist/transports/stdio/transport.js");
const { spoolFolder } = await import("../dist/data/setup.js");

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc");

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const executor = JSON.parse(await readFile(new URL("../../server-core/config/execution/settings.json", import.meta.url), "utf8"));
const chunkBytes = JSON.parse(await readFile(new URL("../../server-core/config/storage/local.json", import.meta.url), "utf8")).chunk_bytes;
const fixture = JSON.parse(await readFile(new URL("./fixtures/report-definition.json", import.meta.url), "utf8"));
const corpus = process.env.SPOTULTRA_TEST_CORPUS_ROOT ?? fileURLToPath(new URL("../../../../spotultra-mcp-corpus", import.meta.url));
const fabric = executor.providers.fabric.origins[0];
const workspaceId = "00000000-0000-4000-8000-000000000001";
const reportId = "00000000-0000-4000-8000-000000000002";
const operation = "fabric/573";
const formerCeilings = { gateway_input: 262144, stdio_buffer: 1048576, private_hop: 1048576, request_body: 1048576 };
const MiB = 1048576;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function isShown(value) {
  return value !== null && typeof value === "object" && typeof value.sha256 === "string" && typeof value.bytes === "number";
}

function expectedSegments(body, payloads) {
  const marks = [];
  const text = JSON.stringify(body, (key, value) => {
    if (!isShown(value)) return value;
    marks.push(value.sha256);
    return `\u0000${marks.length - 1}\u0000`;
  });
  const segments = [];
  const pattern = /"\\u0000(\d+)\\u0000"/gu;
  let from = 0;
  for (const match of text.matchAll(pattern)) {
    segments.push(text.slice(from, match.index));
    const payload = payloads.get(marks[Number(match[1])]);
    assert.notEqual(payload, undefined, "the review names a payload that was not given");
    segments.push(payload);
    from = match.index + match[0].length;
  }
  segments.push(text.slice(from));
  return segments;
}

async function* bigPayload(blocks, seed) {
  const block = Buffer.alloc(3 * 21845);
  for (let index = 0; index < blocks; index += 1) {
    const line = `{"block":${index},"seed":${seed},"text":"${"Lorem ipsum dolor sit amet ".repeat(4)}"}\n`;
    for (let at = 0; at < block.length; at += 1) block[at] = line.charCodeAt(at % line.length);
    yield Buffer.from(block);
  }
}

async function big(blocks, seed) {
  const raw = createHash("sha256");
  const text = createHash("sha256");
  let bytes = 0;
  for await (const block of bigPayload(blocks, seed)) {
    raw.update(block);
    const encoded = block.toString("base64");
    text.update(encoded);
    bytes += encoded.length;
  }
  return { blocks, seed, bytes, sha256: text.digest("hex"), raw_sha256: raw.digest("hex"), async *stream() { for await (const block of bigPayload(blocks, seed)) yield Buffer.from(block.toString("base64")); } };
}

async function filesUnder(folder) {
  const found = [];
  const walk = async (path) => {
    for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory()) await walk(join(path, entry.name));
      else found.push(join(path, entry.name));
    }
  };
  await walk(folder);
  return found;
}

async function harness(t, { threshold } = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-streaming-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const loaded = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, { home: join(directory, "state"), data_home: join(directory, "spotultra-data"), profile: join(directory, "profile.json") });
  const configuration = { ...loaded, corpus_root: corpus, corpus_source: "option" };
  await mkdir(configuration.data_home);
  const files = join(configuration.data_home, settings.data.files_directory);
  await mkdir(files);
  const spoolAt = spoolFolder(configuration.data_home, settings.data);

  const records = [];
  const receiver = { respond: undefined };
  const server = createServer((request, response) => {
    const record = { method: request.method, path: request.url, headers: request.headers, bytes: 0, largest: 0, hash: createHash("sha256"), aborted: false, held: undefined };
    records.push(record);
    request.once("aborted", () => { record.aborted = true; });
    request.once("close", () => { if (!request.complete) record.aborted = true; });
    response.once("close", () => { if (!response.writableEnded) record.aborted = true; });
    if (receiver.respond !== undefined) { receiver.respond(record, request, response); return; }
    request.on("data", (chunk) => {
      if (record.held === undefined) record.held = filesUnder(spoolAt);
      record.bytes += chunk.length;
      record.largest = Math.max(record.largest, chunk.length);
      record.hash.update(chunk);
    });
    request.once("end", () => {
      record.sha256 = record.hash.digest("hex");
      response.writeHead(200, { "content-type": "application/json" });
      response.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const receiverUrl = `http://127.0.0.1:${server.address().port}`;

  const handed = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== fabric) return original(input, init);
    const { dispatcher: _dispatcher, ...rest } = init;
    const sent = { largest: 0, pieces: 0 };
    handed.push(sent);
    const body = rest.body instanceof ReadableStream ? rest.body.pipeThrough(new TransformStream({ transform(chunk, controller) { sent.largest = Math.max(sent.largest, chunk.byteLength); sent.pieces += 1; controller.enqueue(chunk); } })) : rest.body;
    return original(`${receiverUrl}${url.pathname}${url.search}`, { ...rest, body, duplex: "half" });
  };
  t.after(() => { globalThis.fetch = original; });

  const application = await createApplication(configuration);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const handle = serveStdio(() => createGatewayServer(configuration, application.gateway, { instructions: application.instructions, status: application.status }), {
    transport: new SpoolingStdioTransport(stdin, stdout, application.spool, threshold === undefined ? settings.stdio.spool : { ...settings.stdio.spool, threshold_bytes: threshold }, settings.tool.name),
    maxSubscriptions: settings.stdio.max_subscriptions,
  });
  t.after(async () => { stdin.end(); await handle.close(); await application.close(); });

  const waiting = new Map();
  const written = [];
  let rest = "";
  stdout.on("data", (chunk) => {
    rest += chunk.toString("utf8");
    let at;
    while ((at = rest.indexOf("\n")) >= 0) {
      const text = rest.slice(0, at);
      rest = rest.slice(at + 1);
      written.push(text);
      const message = JSON.parse(text);
      waiting.get(message.id)?.(message);
    }
  });
  let next = 1;
  async function write(pieces) {
    for await (const piece of pieces) if (!stdin.write(piece)) await once(stdin, "drain");
  }
  function send(method, params, pieces) {
    const id = next;
    next += 1;
    const answered = new Promise((resolve) => waiting.set(id, resolve));
    const text = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    const done = write(pieces === undefined ? [`${text}\n`] : pieces(text));
    return { id, answered: done.then(() => answered) };
  }
  await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "streaming-upload-test", version: "0.0.0" } }).answered;
  await write([`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`]);

  const digests = new Map();
  async function gateway(request, pieces) {
    const reply = await send("tools/call", { name: settings.tool.name, arguments: request }, pieces).answered;
    const body = JSON.parse(reply.result.content[0].text);
    return body;
  }
  async function called(tool, args, pieces) {
    if (!digests.has(tool)) digests.set(tool, (await gateway({ mode: "describe", server_id: "spotultra/api-operations", tool })).schema_sha256);
    return gateway({ mode: "call", server_id: "spotultra/api-operations", tool, schema_sha256: digests.get(tool), arguments: args }, pieces);
  }
  async function upstream(tool, args, pieces) {
    const body = await called(tool, args, pieces);
    assert.equal(body.error, undefined, JSON.stringify(body.error));
    return JSON.parse(body.result.content[0].text);
  }
  const form = await upstream("operation_form", { id: operation });
  return { configuration, files, spoolAt, records, receiver, handed, written, gateway, called, upstream, send, write, stdin, operation_sha256: form.operation_sha256 };
}

function inlineArguments(h, parts) {
  return { id: operation, operation_sha256: h.operation_sha256, input: { "path:workspaceId": workspaceId, "path:reportId": reportId, "body:definition.format": fixture.format, "body:definition.parts": parts } };
}

function withBig(payload) {
  const marker = "\u0000big\u0000";
  return {
    parts: [...fixture.parts.slice(0, 3), { path: "StaticResources/RegisteredResources/large.json", payloadType: "InlineBase64", payload: marker }, ...fixture.parts.slice(3)],
    pieces: (text) => {
      const quoted = JSON.stringify(marker).slice(1, -1);
      const at = text.indexOf(quoted);
      return (async function* () {
        yield text.slice(0, at);
        yield* payload.stream();
        yield `${text.slice(at + quoted.length)}\n`;
      })();
    },
  };
}

async function writeFixtureFiles(h, folder) {
  const parts = [];
  for (const part of fixture.parts) {
    const path = join(h.files, folder, part.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(part.payload, "base64"));
    parts.push({ path: part.path, payloadType: part.payloadType, payload: { file: `${folder}/${part.path}` } });
  }
  return parts;
}

async function writeBigFile(h, name, payload) {
  const path = join(h.files, name);
  const stream = createWriteStream(path);
  for await (const block of bigPayload(payload.blocks, payload.seed)) if (!stream.write(block)) await once(stream, "drain");
  stream.end();
  await once(stream, "finish");
}

function sampler() {
  const retained = () => { collect(); const usage = process.memoryUsage(); return usage.heapUsed + usage.arrayBuffers; };
  const baseline = retained();
  let peak = baseline;
  const timer = setInterval(() => { peak = Math.max(peak, retained()); }, 20);
  return () => { clearInterval(timer); peak = Math.max(peak, retained()); return peak - baseline; };
}

async function composeAndSend(h, args, pieces) {
  const composed = await h.upstream("operation_compose", args, pieces);
  assert.equal(composed.error, undefined, JSON.stringify(composed.error ?? composed.violations));
  const before = h.records.length;
  const sent = await h.upstream("operation_send", { digest: composed.digest });
  assert.equal(h.records.length, before + 1);
  return { composed, sent, record: h.records.at(-1), handed: h.handed.at(-1) };
}

function checkWire(result, payloads) {
  const { composed, sent, record } = result;
  assert.equal(sent.error, undefined, JSON.stringify(sent));
  assert.equal(sent.http_status, 200, JSON.stringify(sent));
  assert.equal(record.method, "POST");
  assert.equal(record.path, `/v1/workspaces/${workspaceId}/reports/${reportId}/updateDefinition`);
  assert.equal(record.aborted, false);
  assert.equal(record.headers["content-length"], String(record.bytes));
  assert.equal(composed.request.headers["Content-Length"] ?? String(record.bytes), String(record.bytes));
  return expectedSegments(composed.request.body, payloads);
}

async function digestOf(segments) {
  const hash = createHash("sha256");
  let bytes = 0;
  for (const segment of segments) {
    if (typeof segment === "string") { hash.update(segment); bytes += Buffer.byteLength(segment); continue; }
    hash.update("\"");
    for await (const piece of segment.stream()) { hash.update(piece); bytes += piece.length; }
    hash.update("\"");
    bytes += 2;
  }
  return { sha256: hash.digest("hex"), bytes };
}

const spooledParts = fixture.parts.filter((part) => part.payload.length > settings.stdio.spool.threshold_bytes).length;
const fixturePayloads = () => new Map(fixture.parts.map((part) => [sha256(part.payload), JSON.stringify(part.payload)]));

test("the original unminified report definition, refused before at the 256 KiB gateway ceiling, is composed and sent through the public gateway inline and from files, and the receiver gets the exact bytes the review binds", async (t) => {
  const h = await harness(t);
  const args = inlineArguments(h, fixture.parts);
  assert.ok(Buffer.byteLength(JSON.stringify(args)) > formerCeilings.gateway_input);
  const inline = await composeAndSend(h, args);
  const segments = checkWire(inline, fixturePayloads());
  const wire = segments.join("");
  assert.equal(inline.record.sha256, sha256(wire));
  assert.equal(inline.record.bytes, Buffer.byteLength(wire));
  assert.deepEqual(JSON.parse(wire).definition, fixture);
  const theme = fixture.parts.find((part) => part.payload.length > settings.stdio.spool.threshold_bytes);
  assert.ok(theme !== undefined, "the fixture holds a part above the spool threshold");
  assert.equal((await inline.record.held).length, spooledParts, "the large parts waited on disk, not in the ticket");
  assert.deepEqual(await filesUnder(h.spoolAt), []);

  const fromFiles = await writeFixtureFiles(h, "november");
  const filed = await composeAndSend(h, { id: operation, operation_sha256: h.operation_sha256, input: { "path:workspaceId": workspaceId, "path:reportId": reportId, "body:definition.format": fixture.format }, from_file: { "body:definition.parts": fromFiles } });
  const filedWire = checkWire(filed, fixturePayloads()).join("");
  assert.equal(filed.record.sha256, sha256(filedWire));
  assert.equal(filed.record.sha256, inline.record.sha256, "inline and file-backed input send the same bytes");
  assert.ok(filed.handed.largest <= 2 * chunkBytes, `a piece of ${filed.handed.largest} bytes was handed to the connection`);
  for (const line of h.written) assert.equal(JSON.parse(line).jsonrpc, "2.0");
});

test("a definition far past every former SpotUltra ceiling is sent whole inline and from a file, with exact bytes and digest, while peak buffering stays bounded as the payload grows", async (t) => {
  const h = await harness(t);
  const measured = [];
  for (const blocks of [64, 2400]) {
    const payload = await big(blocks, blocks);
    assert.ok(payload.bytes > 2 * Math.max(...Object.values(formerCeilings)));
    const payloads = fixturePayloads();
    payloads.set(payload.sha256, payload);
    const { parts, pieces } = withBig(payload);
    const inlineMemory = sampler();
    const inline = await composeAndSend(h, inlineArguments(h, parts), pieces);
    const inlinePeak = inlineMemory();
    const expected = await digestOf(checkWire(inline, payloads));
    assert.equal(inline.record.sha256, expected.sha256);
    assert.equal(inline.record.bytes, expected.bytes);
    const shown = inline.composed.request.body.definition.parts[3].payload;
    assert.deepEqual(shown, { bytes: payload.bytes, sha256: payload.sha256 });
    assert.deepEqual(await filesUnder(h.spoolAt), []);

    await writeBigFile(h, `large-${blocks}.json`, payload);
    const fromFiles = [...fixture.parts.slice(0, 3), { path: "StaticResources/RegisteredResources/large.json", payloadType: "InlineBase64", payload: { file: `large-${blocks}.json` } }, ...fixture.parts.slice(3)];
    const fileMemory = sampler();
    const filed = await composeAndSend(h, { id: operation, operation_sha256: h.operation_sha256, input: { "path:workspaceId": workspaceId, "path:reportId": reportId, "body:definition.format": fixture.format }, from_file: { "body:definition.parts": fromFiles } });
    const filePeak = fileMemory();
    assert.equal(filed.record.sha256, expected.sha256, "inline and file-backed input send the same bytes");
    assert.equal(filed.composed.request.body.definition.parts[3].payload.file_sha256, payload.raw_sha256);
    measured.push({ payload_bytes: payload.bytes, inline_peak: inlinePeak, file_peak: filePeak, inline_largest_piece: inline.handed.largest, file_largest_piece: filed.handed.largest });
  }
  t.diagnostic(JSON.stringify(measured));
  const [small, large] = measured;
  assert.ok(large.payload_bytes >= 10 * small.payload_bytes);
  assert.equal(large.inline_largest_piece, small.inline_largest_piece, "the largest piece handed to the connection grew with the payload");
  assert.equal(large.file_largest_piece, small.file_largest_piece, "the largest piece handed to the connection grew with the payload");
  const bound = 32 * MiB;
  assert.ok(large.payload_bytes > 6 * bound);
  for (const entry of measured) {
    assert.ok(entry.inline_peak < bound, `inline peak ${entry.inline_peak} for ${entry.payload_bytes}`);
    assert.ok(entry.file_peak < bound, `file peak ${entry.file_peak} for ${entry.payload_bytes}`);
  }
});

test("a Microsoft refusal of a large streamed upload is returned with its status, code and message", async (t) => {
  const h = await harness(t);
  h.receiver.respond = (record, request, response) => {
    request.resume();
    request.once("end", () => {
      response.writeHead(413, { "content-type": "application/json", "x-ms-public-api-error-code": "RequestBodyTooLarge" });
      response.end(JSON.stringify({ requestId: "synthetic-request", errorCode: "RequestBodyTooLarge", message: "The request body is larger than the service accepts." }));
    });
  };
  const payload = await big(96, 7);
  const { parts, pieces } = withBig(payload);
  const composed = await h.upstream("operation_compose", inlineArguments(h, parts), pieces);
  assert.equal(composed.error, undefined);
  const sent = await h.upstream("operation_send", { digest: composed.digest });
  const text = JSON.stringify(sent);
  assert.ok(text.includes("413"), text);
  assert.ok(text.includes("RequestBodyTooLarge"), text);
  assert.ok(text.includes("The request body is larger than the service accepts."), text);
  assert.equal(h.records.length, 1, "the refused request is not sent again");
  assert.deepEqual(await filesUnder(h.spoolAt), []);
});

test("cancelling a send while the receiver holds the stream back ends the request, releases the spooled content, and leaves the gateway serving", async (t) => {
  const h = await harness(t);
  let started;
  const first = new Promise((resolve) => { started = resolve; });
  h.receiver.respond = (record, request) => {
    request.on("data", (chunk) => {
      record.bytes += chunk.length;
      started();
      request.pause();
      setTimeout(() => request.resume(), 25);
    });
  };
  const payload = await big(256, 3);
  const { parts, pieces } = withBig(payload);
  const composed = await h.upstream("operation_compose", inlineArguments(h, parts), pieces);
  assert.equal(composed.error, undefined);
  assert.equal((await filesUnder(h.spoolAt)).length, spooledParts + 1);
  const digest = (await h.send("tools/call", { name: settings.tool.name, arguments: { mode: "describe", server_id: "spotultra/api-operations", tool: "operation_send" } }).answered);
  const schema = JSON.parse(digest.result.content[0].text).schema_sha256;
  const sending = h.send("tools/call", { name: settings.tool.name, arguments: { mode: "call", server_id: "spotultra/api-operations", tool: "operation_send", schema_sha256: schema, arguments: { digest: composed.digest } } });
  await first;
  await h.write([`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: sending.id } })}\n`]);
  const deadline = Date.now() + 10000;
  while ((!h.records[0].aborted || (await filesUnder(h.spoolAt)).length > 0) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.records[0].aborted, true, "the outbound request was not ended");
  assert.ok(h.records[0].bytes < payload.bytes);
  assert.deepEqual(await filesUnder(h.spoolAt), []);
  h.receiver.respond = undefined;
  const again = await h.upstream("operation_compose", inlineArguments(h, fixture.parts));
  assert.equal(again.error, undefined);
  assert.equal((await filesUnder(join(h.spoolAt, "held"))).length, spooledParts, "an unsent ticket holds its spooled parts on disk");
  const sent = await h.upstream("operation_send", { digest: again.digest });
  assert.equal(sent.http_status, 200);
  assert.deepEqual(await filesUnder(h.spoolAt), []);
});

test("a compose refused after its content was spooled leaves nothing on disk, and closing the input mid-call removes the spool folder", async (t) => {
  const h = await harness(t);
  const payload = await big(32, 5);
  const { parts, pieces } = withBig(payload);
  const refused = await h.upstream("operation_compose", { ...inlineArguments(h, parts), input: { ...inlineArguments(h, parts).input, "path:workspaceId": "not-a-workspace" } }, pieces);
  assert.notEqual(refused.error, undefined);
  assert.deepEqual(await filesUnder(h.spoolAt), []);
  const text = JSON.stringify({ jsonrpc: "2.0", id: 999, method: "tools/call", params: { name: settings.tool.name, arguments: { mode: "call", server_id: "spotultra/api-operations", tool: "operation_compose", schema_sha256: "0".repeat(64), arguments: inlineArguments(h, parts) } } });
  const quoted = JSON.stringify("\u0000big\u0000").slice(1, -1);
  await h.write([text.slice(0, text.indexOf(quoted))]);
  let written = 0;
  for await (const piece of payload.stream()) {
    await h.write([piece]);
    written += piece.length;
    if (written > 4 * MiB) break;
  }
  const deadline = Date.now() + 5000;
  while ((await filesUnder(h.spoolAt)).length <= spooledParts && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await filesUnder(h.spoolAt)).length, spooledParts + 1, "the arriving value was not spooled");
  h.stdin.end();
  const closed = Date.now() + 5000;
  while ((await readdir(h.spoolAt).then(() => true, () => false)) && Date.now() < closed) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await readdir(h.spoolAt).then(() => true, () => false), false, "the spool folder outlived the input");
});

test("a long string in a gateway member other than the call's arguments reaches the gateway as its text, and nothing is left on disk", async (t) => {
  const h = await harness(t);
  const query = `${"report ".repeat(12000)}definition`;
  assert.ok(Buffer.byteLength(query) > settings.stdio.spool.threshold_bytes);
  const servers = await h.gateway({ mode: "search", query });
  assert.equal(servers.error, undefined, JSON.stringify(servers.error));
  const plain = await h.gateway({ mode: "search", query: "report definition" });
  assert.equal(servers.kind, plain.kind);
  assert.deepEqual(await filesUnder(h.spoolAt), []);
});

const gatewaySpooled = JSON.parse(await readFile(new URL("../../gateway-core/config/routing/spooled.json", import.meta.url), "utf8")).messages;
const contractSpooled = JSON.parse(await readFile(new URL("../../server-core/config/requests/spooled.json", import.meta.url), "utf8")).unchecked;

test("a spooled argument is held to the tool schema's maxLength by its length, and a spooled argument in a patterned field is refused with its own diagnostic", async (t) => {
  const h = await harness(t, { threshold: 64 });
  const fits = await h.called("operation_search", { query: "lakehouse ".repeat(20) });
  assert.equal(fits.error, undefined, JSON.stringify(fits.error));
  const long = await h.called("operation_search", { query: "lakehouse ".repeat(30) });
  assert.equal(long.error.code, "arguments_invalid");
  assert.equal(long.error.message, gatewaySpooled.length);
  assert.equal(long.error.details.keyword, "maxLength");
  assert.equal(long.error.details.path, "/query");
  const patterned = await h.called("operation_describe", { id: `fabric/${"4".repeat(80)}` });
  assert.equal(patterned.error.code, "arguments_invalid");
  assert.equal(patterned.error.message, gatewaySpooled.unchecked);
  assert.equal(patterned.error.details.keyword, "pattern");
  assert.equal(patterned.error.details.path, "/id");
  assert.equal(h.records.length, 0);
  assert.deepEqual(await filesUnder(h.spoolAt), []);
});

test("a spooled body text is held to its contract's max_length as a text given in the call is, and one for a member with a pattern is refused as not checked", async (t) => {
  const h = await harness(t, { threshold: 64 });
  const lakehouse = (await h.upstream("operation_form", { id: "fabric/411" })).operation_sha256;
  const compose = (input) => h.upstream("operation_compose", { id: "fabric/411", operation_sha256: lakehouse, input: { "path:workspaceId": workspaceId, "body:displayName": "Sales", ...input } });
  const within = await compose({ "body:description": "d".repeat(200) });
  assert.equal(within.error, undefined, JSON.stringify(within.error ?? within.violations));
  assert.deepEqual(within.request.body.description, { bytes: 200, sha256: sha256("d".repeat(200)) });
  const over = await compose({ "body:description": "d".repeat(300) });
  assert.equal(over.error.code, "compose_refused");
  assert.deepEqual(over.violations.map((entry) => [entry.key, entry.code, entry.bound]), [["body:description", "constraint_violated", "max_length"]]);
  const patterned = await compose({ "body:displayName": "s".repeat(100) });
  assert.equal(patterned.error.code, "compose_refused");
  assert.equal(patterned.error.message, contractSpooled);
  assert.deepEqual(patterned.violations.map((entry) => [entry.key, entry.code, entry.bound]), [["body:displayName", "spooled_text_not_checked", "pattern"]]);
  assert.equal(h.records.length, 0);
  assert.equal((await filesUnder(join(h.spoolAt, "held"))).length, 1, "only the composed request's text is held");
});

test("a byte-order mark in a spooled text reaches the receiver byte for byte, and a long text to a tool that does not take a spool path arrives as its text", async (t) => {
  const h = await harness(t, { threshold: 64 });
  const lakehouse = (await h.upstream("operation_form", { id: "fabric/411" })).operation_sha256;
  const description = `\ufeff${"d".repeat(100)}\ufeff${"e".repeat(50)}`;
  const composed = await h.upstream("operation_compose", { id: "fabric/411", operation_sha256: lakehouse, input: { "path:workspaceId": workspaceId, "body:displayName": "Sales", "body:description": description } });
  assert.equal(composed.error, undefined, JSON.stringify(composed.error ?? composed.violations));
  assert.deepEqual(composed.request.body.description, { bytes: Buffer.byteLength(description), sha256: sha256(description) });
  h.receiver.respond = (record, request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.once("end", () => {
      record.body = Buffer.concat(chunks);
      response.writeHead(201, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "00000000-0000-4000-8000-000000000411" }));
    });
  };
  const sent = await h.upstream("operation_send", { digest: composed.digest });
  assert.ok(sent.http_status === 201 || sent.http_status === 200, JSON.stringify(sent));
  assert.equal(JSON.parse(h.records[0].body.toString("utf8")).description, description);
  assert.ok(h.records[0].body.includes(Buffer.from("\ufeff")));
  const topic = "t".repeat(200);
  const reply = await h.send("tools/call", { name: settings.tools.instructions.name, arguments: { topic } }).answered;
  const text = JSON.stringify(reply);
  assert.equal(text.includes(h.spoolAt), false, text.slice(0, 300));
  assert.equal(reply.result.isError, true);
  assert.deepEqual(await filesUnder(h.spoolAt), []);
});

test("a spooled text for a member with format byte is checked as base64 while it is read, and taken when it is canonical", async (t) => {
  const h = await harness(t, { threshold: 64 });
  const form = await h.upstream("operation_form", { id: "onelake/23" });
  const input = {};
  for (const slot of form.slots) if (slot.required && slot.server_owned !== true && slot.location !== "body") input[slot.key] = slot.name === "itemRelativePath" ? "Files/large.bin" : workspaceId;
  const block = Buffer.alloc(60, 7).toString("base64");
  const taken = await h.upstream("operation_compose", { id: "onelake/23", operation_sha256: form.operation_sha256, input: { ...input, "body:Latest": [block] } });
  assert.equal(taken.error, undefined, JSON.stringify(taken.error ?? taken.violations));
  const refused = await h.upstream("operation_compose", { id: "onelake/23", operation_sha256: form.operation_sha256, input: { ...input, "body:Latest": [`${block.slice(0, 40)}!${block.slice(41)}`] } });
  assert.equal(refused.error.code, "compose_refused");
  assert.deepEqual(refused.violations.map((entry) => [entry.code, entry.bound]), [["constraint_violated", "format"]]);
});
