import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs, { createWriteStream } from "node:fs";
import fsPromises, { mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

const tenant = "00000000-0000-4000-8000-0000000000aa";
const sqlToken = "eyJTUUxGQUtFIn0.c3FsLXRva2VuLWZha2UtcGF5bG9hZA.U0lHTkFUVVJFLVNRTA";
mock.module("@spotultra/authentication", {
  namedExports: {
    createAuthentication: () => ({
      status: async () => ({}),
      context: async () => ({ tenant_id: tenant, account_id: "tester" }),
      acquire: async (resource) => resource === "sql" ? sqlToken : "test-token",
      granted: async () => undefined,
      optional: async () => ({}),
    }),
    createApplicationAuthentication: () => ({ context: () => undefined, acquire: async () => { throw new Error("no application identity"); } }),
    dependencyHealth: async () => ({ state: "loaded" }),
  },
});

const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
const { loadConfiguration } = await import("../dist/configuration/load.js");
const { createApplication } = await import("../dist/composition/application.js");
const { createGatewayServer } = await import("../dist/server/create-server.js");
const { SpoolingStdioTransport } = await import("../dist/transports/stdio/transport.js");
const { callServices } = await import("../dist/transports/stdio/serve.js");
const { spoolFolder } = await import("../dist/data/setup.js");

for (const flag of ["--expose-gc", "--no-concurrent-array-buffer-sweeping"]) setFlagsFromString(flag);
const collect = runInNewContext("gc");

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const maxUploadPieceBytes = 128 * 1024;
const fixture = JSON.parse(await readFile(new URL("./fixtures/report-definition.json", import.meta.url), "utf8"));
const corpus = process.env.SPOTULTRA_TEST_CORPUS_ROOT ?? fileURLToPath(new URL("../../../../spotultra-corpus", import.meta.url));
const providerOrigins = new Set(["https://api.fabric.microsoft.com", "https://api.powerbi.com", "https://api.onelake.fabric.microsoft.com", "https://onelake.table.fabric.microsoft.com", "https://graph.microsoft.com"]);
const workspaceId = "00000000-0000-4000-8000-000000000001";
const reportId = "00000000-0000-4000-8000-000000000002";
const operation = "fabric/573";
const formerCeilings = { gateway_input: 262144, stdio_buffer: 1048576, private_hop: 1048576, request_body: 1048576 };
const MiB = 1048576;
const memorySampleMs = 100;
const heavyTest = { timeout: 120000 };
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

async function harness(t, { threshold, ceiling, binding } = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-streaming-")));
  const loaded = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, { home: join(directory, "state"), data_home: join(directory, "spotultra-data"), profile: join(directory, "profile.json") });
  const spoolSettings = { ...loaded.settings.stdio.spool, ...(threshold === undefined ? {} : { threshold_bytes: threshold }), ...(ceiling === undefined ? {} : { check_max_bytes: ceiling }) };
  const configuration = { ...loaded, settings: { ...loaded.settings, stdio: { ...loaded.settings.stdio, spool: spoolSettings } }, corpus_root: corpus, corpus_source: "option" };
  await mkdir(configuration.data_home);
  if (binding) {
    const user = join(configuration.data_home, settings.data.user_directory, settings.data.servers_directory, "api-operations");
    await mkdir(user, { recursive: true });
    await writeFile(join(user, "credential-bindings.json"), JSON.stringify({ bindings: { [binding]: { environment: "SPOTULTRA_FIXTURE_SPOOL_BINDING", encoding: "utf8" } } }));
  }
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
  const privateGate = { tool: undefined, reached: undefined, opened: undefined };
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") {
      const gated = privateGate.tool !== undefined && typeof init.body === "string" && init.body.includes(`"name":"${privateGate.tool}"`);
      if (gated) {
        privateGate.tool = undefined;
        privateGate.reached();
        await privateGate.opened;
      }
      return original(input, init);
    }
    if (!providerOrigins.has(url.origin)) throw new Error(`the test sends nothing beyond this machine: ${url.origin}`);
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
  const handle = serveStdio(() => createGatewayServer(configuration, application.gateway, { instructions: application.instructions, status: application.status, ...callServices(application.spool) }), {
    transport: new SpoolingStdioTransport(stdin, stdout, application.spool, spoolSettings, settings.tool.name),
    maxSubscriptions: settings.stdio.max_subscriptions,
  });
  t.after(async () => { stdin.end(); await handle.close(); await application.close(); });
  t.after(() => rm(directory, { recursive: true, force: true }));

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
  function send(method, params, pieces, reused) {
    const id = reused ?? next;
    if (reused === undefined) next += 1;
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
  function answersTo(id, count) {
    const found = () => written.map((text) => JSON.parse(text)).filter((message) => message.id === id);
    return new Promise((resolve) => {
      const check = () => {
        const answers = found();
        if (answers.length < count) return;
        stdout.off("data", check);
        resolve(answers);
      };
      stdout.on("data", check);
      check();
    });
  }
  function holdPrivate(tool) {
    let open;
    privateGate.opened = new Promise((resolve) => { open = resolve; });
    const reached = new Promise((resolve) => { privateGate.reached = resolve; });
    privateGate.tool = tool;
    return { reached, open };
  }
  async function schemaOf(tool) {
    if (!digests.has(tool)) digests.set(tool, (await gateway({ mode: "describe", server_id: "spotultra/api-operations", tool })).schema_sha256);
    return digests.get(tool);
  }
  const form = await upstream("operation_form", { id: operation });
  const h = { configuration, files, spoolAt, records, receiver, handed, written, gateway, called, upstream, send, write, stdin, answersTo, holdPrivate, schemaOf, operation_sha256: form.operation_sha256 };
  return h;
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

function sampler(t) {
  const retained = () => { collect(); const usage = process.memoryUsage(); return usage.heapUsed + usage.arrayBuffers; };
  const baseline = retained();
  let peak = baseline;
  const timer = setInterval(() => { peak = Math.max(peak, retained()); }, memorySampleMs).unref();
  t.after(() => clearInterval(timer));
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

test("the gateway describes and calls the authored file upload planner with its schema digest", async (t) => {
  const h = await harness(t);
  const tool = "operation_plan";
  assert.match(await h.schemaOf(tool), /^[a-f0-9]{64}$/u);
  const plan = await h.upstream(tool, { goal: { operations: ["onelake/15"], need: { said: "Upload the files in a folder" } }, answers: {} });
  assert.equal(plan.runnable, false);
  assert.ok(plan.questions.length > 0);
  for (const set of [{ folder: "picked", files: ["picked/a.csv"] }, {}, { files: [] }, { files: [7] }, { folder: "" }, { folder: "picked", extra: true }]) {
    const goal = { operations: ["onelake/15"], need: { said: "Upload the files in a folder" } };
    const answers = { "g1/body:$root": { from: "person", said: "Upload the folder picked and the file picked/a.csv", set } };
    for (const [name, args] of [["operation_plan", { goal, answers }], ["operation_run", { goal, answers, plan_sha256: "a".repeat(64) }]]) {
      const reply = await h.called(name, args);
      assert.equal(reply.error?.code, "arguments_invalid", JSON.stringify([name, set, reply]));
    }
  }
});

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
  assert.ok(filed.handed.largest <= maxUploadPieceBytes, `a piece of ${filed.handed.largest} bytes was handed to the connection`);
  for (const line of h.written) assert.equal(JSON.parse(line).jsonrpc, "2.0");
});

test("a definition far past every former SpotUltra ceiling is sent whole inline and from a file, with exact bytes and digest, while peak buffering stays bounded as the payload grows", heavyTest, async (t) => {
  const h = await harness(t);
  const measured = [];
  for (const blocks of [64, 2400]) {
    const payload = await big(blocks, blocks);
    assert.ok(payload.bytes > 2 * Math.max(...Object.values(formerCeilings)));
    const payloads = fixturePayloads();
    payloads.set(payload.sha256, payload);
    const { parts, pieces } = withBig(payload);
    const inlineMemory = sampler(t);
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
    const fileMemory = sampler(t);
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

const gatewaySpooled = JSON.parse(await readFile(new URL("../../gateway-core/config/routing/spooled.json", import.meta.url), "utf8"));
const contractSpooled = "A text in this request was set aside on disk as it arrived, and it is larger than Spotultra reads back into memory to check a member's pattern or format, so that check could not be made (spooled_check_unavailable). This does not mean the value is invalid; the request is refused because the check is unavailable. A value checked this way must be smaller than that ceiling.";
const threshold = settings.stdio.spool.threshold_bytes;
const lakehouseId = "00000000-0000-4000-8000-000000000003";
const period = (length, last = "0") => `${"0".repeat(length - 10)}7:01:00:0${last}`;
const padded = (prefix, length, fill = "a") => prefix + fill.repeat(length - [...prefix].length);
const lake = { "path:workspaceId": workspaceId, "path:lakehouseId": lakehouseId, "path:tableName": "Sales", "body:pathType": "File" };
const reproduced = [
  { id: "fabric/420", slot: "body:executionData.vacuumSettings.retentionPeriod", base: { "path:workspaceId": workspaceId, "path:lakehouseId": lakehouseId, "body:executionData.tableName": "Sales" }, valid: (length) => period(length), invalid: (length) => period(length, "!"), bound: "pattern" },
  { id: "fabric/424", slot: "body:relativePath", base: { ...lake, "path:schemaName": "dbo" }, valid: (length) => padded("Files/", length), invalid: (length) => padded("Filez/", length), bound: "pattern" },
  { id: "fabric/426", slot: "body:relativePath", base: lake, valid: (length) => padded("Files/", length), invalid: (length) => padded("Filez/", length), bound: "pattern" },
  { id: "power-bi/195", slot: "body:fileUrl", base: { "query:datasetDisplayName": "Example.pbix", "path:groupId": workspaceId }, valid: (length) => padded("https://example.test/import/", length), invalid: (length) => padded("https://example.test/import /", length), bound: "format" },
  { id: "power-bi/249", slot: "body:fileUrl", base: { "query:datasetDisplayName": "Example.pbix" }, valid: (length) => padded("https://example.test/import/", length), invalid: (length) => padded("https://example.test/import /", length), bound: "format" },
  { id: "fabric/378", slot: "body:target.amazonS3.location", base: { "path:workspaceId": workspaceId, "path:itemId": reportId, "body:path": "Files", "body:name": "Example", "body:target.amazonS3.subpath": "/folder", "body:target.amazonS3.connectionId": workspaceId }, valid: (length) => padded("https://example.test/bucket/", length), invalid: (length) => padded("https://example.test/bucket /", length), bound: "format" },
];

const escapedAll = (value) => Array.from({ length: value.length }, (_, at) => `\\u${value.charCodeAt(at).toString(16).padStart(4, "0")}`).join("");

function spelled(value, spelling, pieceBytes) {
  return (text) => {
    const literal = JSON.stringify(value);
    assert.ok(text.includes(literal));
    const wire = spelling === "escaped" ? `"${escapedAll(value)}"` : literal;
    const line = Buffer.from(`${text.replace(literal, () => wire)}\n`);
    if (pieceBytes === undefined) return [line];
    const pieces = [];
    for (let at = 0; at < line.length; at += pieceBytes) pieces.push(line.subarray(at, at + pieceBytes));
    return pieces;
  };
}

async function composedWith(h, spec, value, pieces) {
  const form = await h.upstream("operation_form", { id: spec.id });
  const args = { id: spec.id, operation_sha256: form.operation_sha256, input: { ...spec.base, [spec.slot]: value } };
  const before = h.records.length;
  const reply = await h.called("operation_compose", args, pieces);
  assert.equal(reply.error, undefined, JSON.stringify(reply.error));
  const body = JSON.parse(reply.result.content[0].text);
  assert.equal(h.records.length, before, "composition sent nothing");
  return { digest: body.digest, code: body.error?.code, message: body.error?.message, violations: (body.violations ?? []).map((entry) => [entry.key, entry.code, entry.bound]) };
}

function composed(h, spec, value, spelling, pieceBytes) {
  return composedWith(h, spec, value, spelled(value, spelling, pieceBytes));
}

function streamedPeriod(zeros) {
  const marker = "\u0000period\u0000";
  return {
    marker,
    pieces: (text) => {
      const quoted = JSON.stringify(marker).slice(1, -1);
      const at = text.indexOf(quoted);
      return (async function* () {
        yield text.slice(0, at);
        const block = "0".repeat(threshold);
        for (let left = zeros; left > 0; left -= block.length) yield block.slice(0, Math.min(left, block.length));
        yield `7:01:00:00${text.slice(at + quoted.length)}\n`;
      })();
    },
  };
}

async function sentField(h, digest, read) {
  const received = [];
  h.receiver.respond = (record, request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.once("end", () => {
      received.push(read(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
      response.writeHead(202, { "content-type": "application/json" });
      response.end();
    });
  };
  const sent = await h.upstream("operation_send", { digest, wait_for_completion: false });
  assert.ok(sent.http_status === 202, JSON.stringify(sent));
  h.receiver.respond = undefined;
  return received;
}

test("the six reproduced fields give a value the same verdict spelled plainly and as Unicode escapes, and the escaped spelling is not spooled for its wire length", async (t) => {
  const h = await harness(t);
  const length = 10923;
  for (const spec of reproduced) {
    for (const [value, valid] of [[spec.valid(length), true], [spec.invalid(length), false]]) {
      const plain = await composed(h, spec, value, "plain");
      const escaped = await composed(h, spec, value, "escaped");
      assert.ok(Buffer.byteLength(escapedAll(value)) > threshold, "the escaped spelling is longer on the wire than the threshold");
      assert.deepEqual([escaped.code, escaped.violations], [plain.code, plain.violations], `${spec.id} ${valid}`);
      assert.equal(Boolean(plain.digest), valid, `${spec.id} ${JSON.stringify(plain.violations)}`);
      assert.equal(Boolean(escaped.digest), valid);
      if (!valid) assert.deepEqual(plain.violations, [[spec.slot, "constraint_violated", spec.bound]]);
      assert.deepEqual(await filesUnder(join(h.spoolAt, "held")), [], "a value of 10,923 characters is held in memory, however it is spelled");
    }
  }
  assert.equal(h.records.length, 0);
});

test("around the shipping threshold a spooled value is checked as the same value held in memory, the valid one is sent byte for byte once, and escapes and UTF-8 split across pieces change nothing", async (t) => {
  const kept = await harness(t, { threshold: 8 * threshold });
  const spooled = await harness(t);
  const [retention, relative, imported, shortcut] = [reproduced[0], reproduced[2], reproduced[3], reproduced[5]];
  const cases = [
    [retention, period(threshold), "plain"],
    [retention, period(threshold + 1), "plain"],
    [retention, period(threshold + 1), "escaped"],
    [retention, period(threshold + 1, "!"), "plain"],
    [retention, period(threshold + 1, "!"), "escaped"],
    [relative, padded("Files/é漢", threshold + 3, "é"), "plain"],
    [relative, padded("Files/é漢", threshold + 3, "é"), "escaped"],
    [relative, padded("Filez/é漢", threshold + 3, "é"), "plain"],
    [imported, padded("https://example.test/import/漢", threshold + 1), "plain"],
    [imported, padded("https://example.test/import /", threshold + 1), "escaped"],
    [imported, padded("https://example.test/import/\u0001", threshold + 1), "escaped"],
    [shortcut, padded("https://example.test/bucket/", threshold + 1), "escaped"],
    [shortcut, padded("https://example.test/bucket /", threshold + 1), "plain"],
  ];
  for (const [spec, value, spelling] of cases) {
    const inMemory = await composed(kept, spec, value, spelling, 4093);
    const onDisk = await composed(spooled, spec, value, spelling, 4093);
    assert.deepEqual([onDisk.code, onDisk.violations], [inMemory.code, inMemory.violations], `${spec.id} ${spelling} ${value.slice(-12)}`);
    assert.equal(Boolean(onDisk.digest), inMemory.code === undefined);
    if (onDisk.digest === undefined) continue;
    const field = spec === retention ? (body) => body.executionData.vacuumSettings.retentionPeriod : spec === relative ? (body) => body.relativePath : spec === shortcut ? (body) => body.target.amazonS3.location : (body) => body.fileUrl;
    const received = await sentField(spooled, onDisk.digest, field);
    assert.deepEqual(received.map(sha256), [sha256(value)], "the receiver got the field once, byte for byte");
  }
  assert.deepEqual(await filesUnder(spooled.spoolAt), []);
});

async function watchedSpool(t, folder) {
  const watched = { writes: [], reads: [] };
  const inSpool = (path) => typeof path === "string" && path.startsWith(folder + sep);
  const probePath = join(dirname(dirname(folder)), "probe");
  const probe = await open(probePath, "w");
  const handles = Object.getPrototypeOf(probe);
  await probe.close();
  await rm(probePath);
  const append = handles.appendFile;
  t.mock.method(handles, "appendFile", function (data, ...rest) { watched.writes.push(Buffer.byteLength(data)); return append.call(this, data, ...rest); });
  const readSync = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (path, ...rest) => { const read = readSync(path, ...rest); if (inSpool(path)) watched.reads.push(Buffer.byteLength(read)); return read; });
  const readWhole = fsPromises.readFile;
  t.mock.method(fsPromises, "readFile", async (path, ...rest) => { const read = await readWhole(path, ...rest); if (inSpool(path)) watched.reads.push(Buffer.byteLength(read)); return read; });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return watched;
}

test("a spooled value is checked when it fits the ceiling and refused as check unavailable with no digest past it, never read whole past the ceiling and written in pieces that do not grow with it, and one proven too long is refused as invalid", async (t) => {
  const ceiling = 2 * threshold;
  const h = await harness(t, { ceiling });
  const [retention] = reproduced;
  const watched = await watchedSpool(t, h.spoolAt);
  const fits = await composed(h, retention, period(ceiling), "plain");
  assert.equal(fits.code, undefined, JSON.stringify(fits.violations));
  assert.notEqual(fits.digest, undefined);
  assert.deepEqual(watched.reads, [ceiling], "a value at the ceiling is read back once, whole");
  const measured = [];
  for (const length of [ceiling + 1, 16 * ceiling, 160 * ceiling]) {
    watched.writes.length = 0;
    watched.reads.length = 0;
    const streamed = streamedPeriod(length - 10);
    const refused = await composedWith(h, retention, streamed.marker, streamed.pieces);
    measured.push({ length, largest_write: Math.max(...watched.writes), writes: watched.writes.length, reads: [...watched.reads] });
    assert.equal(refused.code, "compose_refused");
    assert.equal(refused.message, contractSpooled);
    assert.equal(refused.digest, undefined);
    assert.deepEqual(refused.violations, [[retention.slot, "spooled_check_unavailable", "pattern"]]);
    assert.deepEqual(watched.reads, [], "a value past the ceiling is never read back whole");
    assert.equal(watched.writes.reduce((total, bytes) => total + bytes, 0), length, "the spool holds the whole value on disk");
  }
  t.diagnostic(JSON.stringify(measured));
  const pieceBound = settings.stdio.spool.chunk_bytes;
  for (const entry of measured) assert.ok(entry.largest_write <= pieceBound, `a piece of ${entry.largest_write} bytes for a value of ${entry.length}`);
  assert.equal(measured.at(-1).largest_write, measured[1].largest_write, "the largest piece grew with the value");
  const lakehouse = (await h.upstream("operation_form", { id: "fabric/411" })).operation_sha256;
  const proven = await h.upstream("operation_compose", { id: "fabric/411", operation_sha256: lakehouse, input: { "path:workspaceId": workspaceId, "body:displayName": "s".repeat(ceiling + 1) } });
  assert.deepEqual(proven.violations.map((entry) => [entry.key, entry.code, entry.bound]), [["body:displayName", "constraint_violated", "max_length"]]);
  assert.equal(h.records.length, 0);
  assert.equal((await filesUnder(join(h.spoolAt, "held"))).length, 1, "only the composed request's text is held");
});

test("at the gateway a spooled argument is held to the tool schema by its content: a long valid id passes its pattern, an invalid one is refused before dispatch, and one past the ceiling is refused as check unavailable", async (t) => {
  const h = await harness(t, { ceiling: 2 * threshold });
  const fits = await h.called("operation_describe", { id: `fabric/${"4".repeat(threshold + 1)}` });
  assert.equal(fits.error, undefined, JSON.stringify(fits.error));
  assert.equal(JSON.parse(fits.result.content[0].text).error.code, "operation_not_found");
  const invalid = await h.called("operation_describe", { id: `fabric/${"4".repeat(threshold)}!` });
  assert.equal(invalid.error.code, "arguments_invalid");
  assert.deepEqual(invalid.error.details.violations.map((entry) => [entry.path, entry.rule]), [["/id", "pattern"]]);
  const unavailable = await h.called("operation_describe", { id: `fabric/${"4".repeat(2 * threshold + 1)}` });
  assert.equal(unavailable.error.code, gatewaySpooled.codes.unavailable);
  assert.equal(unavailable.error.message, gatewaySpooled.messages.unavailable);
  assert.deepEqual(unavailable.error.details.violations.map((entry) => [entry.path, entry.rule]), [["/id", "pattern"]]);
  assert.equal(JSON.stringify(unavailable.error).includes(h.spoolAt), false);
  const long = await h.called("operation_search", { query: "lakehouse ".repeat(threshold / 8) });
  assert.equal(long.error.code, "arguments_invalid");
  assert.deepEqual(long.error.details.violations.map((entry) => [entry.path, entry.rule]), [["/query", "maxLength"]]);
  assert.equal(JSON.stringify(long.error).includes(h.spoolAt), false);
  assert.equal(h.records.length, 0);
  assert.deepEqual(await filesUnder(h.spoolAt), []);
});

test("a spooled body text is held to its contract's max_length, and one for a member with a pattern is checked by its content as a text given in the call is", async (t) => {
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
  assert.equal(patterned.error, undefined, JSON.stringify(patterned.error ?? patterned.violations));
  const unmatched = await compose({ "body:displayName": `9${"s".repeat(99)}` });
  assert.deepEqual(unmatched.violations.map((entry) => [entry.key, entry.code, entry.bound]), [["body:displayName", "constraint_violated", "pattern"]]);
  assert.equal(h.records.length, 0);
  assert.equal((await filesUnder(join(h.spoolAt, "held"))).length, 2, "only the composed requests' texts are held");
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

test("a spooled text for a member with format byte is checked as base64 as a text given in the call is, and taken when it is canonical", async (t) => {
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

test("a compose whose JSON-RPC id another call reuses while it runs composes and sends its content byte for byte, never a spool path", async (t) => {
  const h = await harness(t);
  const payload = await big(32, 7);
  const payloads = fixturePayloads();
  payloads.set(payload.sha256, payload);
  const { parts, pieces } = withBig(payload);
  const schema = await h.schemaOf("operation_compose");
  const gate = h.holdPrivate("operation_compose");
  const composing = h.send("tools/call", { name: settings.tool.name, arguments: { mode: "call", server_id: "spotultra/api-operations", tool: "operation_compose", schema_sha256: schema, arguments: inlineArguments(h, parts) } }, pieces);
  await gate.reached;
  h.send("tools/call", { name: settings.tool.name, arguments: { mode: "search", query: "report" } }, undefined, composing.id);
  const [searched] = await h.answersTo(composing.id, 1);
  assert.equal(JSON.parse(searched.result.content[0].text).error, undefined);
  gate.open();
  const [, answered] = await h.answersTo(composing.id, 2);
  const composed = JSON.parse(JSON.parse(answered.result.content[0].text).result.content[0].text);
  assert.deepEqual(composed.request.body.definition.parts[3].payload, { bytes: payload.bytes, sha256: payload.sha256 });
  const sent = await h.upstream("operation_send", { digest: composed.digest });
  const expected = await digestOf(checkWire({ composed, sent, record: h.records.at(-1) }, payloads));
  assert.equal(h.records.at(-1).sha256, expected.sha256);
  assert.deepEqual(await filesUnder(h.spoolAt), []);
});

test("a compose cancelled while its call waits at the private hop sends nothing, answers nothing and leaves nothing on disk", async (t) => {
  const h = await harness(t);
  const payload = await big(32, 8);
  const { parts, pieces } = withBig(payload);
  const schema = await h.schemaOf("operation_compose");
  const gate = h.holdPrivate("operation_compose");
  const composing = h.send("tools/call", { name: settings.tool.name, arguments: { mode: "call", server_id: "spotultra/api-operations", tool: "operation_compose", schema_sha256: schema, arguments: inlineArguments(h, parts) } }, pieces);
  await gate.reached;
  assert.equal((await filesUnder(h.spoolAt)).length, spooledParts + 1);
  await h.write([`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: composing.id } })}\n`]);
  const deadline = Date.now() + 10000;
  while ((await filesUnder(h.spoolAt)).length > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(await filesUnder(h.spoolAt), []);
  gate.open();
  const again = await composeAndSend(h, inlineArguments(h, fixture.parts));
  assert.equal(again.sent.http_status, 200);
  assert.equal(h.records.length, 1);
  assert.equal(h.written.map((text) => JSON.parse(text)).filter((message) => message.id === composing.id).length, 0);
  assert.deepEqual(await filesUnder(h.spoolAt), []);
});

function manyParts(count, seed) {
  return Array.from({ length: count }, (_, index) => ({ path: `Many/${seed}/${index}.json`, payloadType: "InlineBase64", payload: Buffer.from(`{"part":${index},"seed":${seed},"pad":"${"x".repeat(40)}"}`).toString("base64") }));
}

test("a large review crosses the gateway as one complete review file and one single-use send digest", heavyTest, async (t) => {
  const h = await harness(t, { threshold: 16 });
  const shown = (text) => ({ bytes: Buffer.byteLength(text), sha256: sha256(text) });
  for (const count of [1100, 2400]) {
    const parts = manyParts(count, count);
    const before = h.records.length;
    const composed = await h.upstream("operation_compose", { id: operation, operation_sha256: h.operation_sha256, input: {
      "path:workspaceId": workspaceId, "path:reportId": reportId, "body:definition.parts": parts,
    } });
    assert.ok(composed.digest, JSON.stringify(composed.error));
    assert.equal(h.records.length, before);
    const file = await readFile(composed.review_file.path);
    if (process.platform !== "win32") assert.equal((await fsPromises.stat(composed.review_file.path)).mode & 0o077, 0);
    assert.equal(file.length, composed.review_file.bytes);
    assert.equal(sha256(file), composed.review_file.sha256);
    assert.ok(!file.toString().includes(composed.digest));
    const review = JSON.parse(file);
    assert.equal(review.operation_sha256, h.operation_sha256);
    assert.equal(review.request.method, "POST");
    assert.equal(review.request.url, "https://api.fabric.microsoft.com/v1/workspaces/" + workspaceId + "/reports/" + reportId + "/updateDefinition");
    assert.deepEqual(review.request.body.definition.parts, parts.map(({ path, payload, payloadType }) => ({
      path: Buffer.byteLength(path) > 16 ? shown(path) : path, payload: shown(payload), payloadType,
    })));
    const sent = await h.upstream("operation_send", { digest: composed.digest });
    assert.equal(sent.http_status, 200);
    const payloads = new Map(parts.flatMap(({ path, payload }) => [path, payload].map((value) => [sha256(value), JSON.stringify(value)])));
    const wire = expectedSegments(review.request.body, payloads).join("");
    assert.deepEqual(JSON.parse(wire).definition.parts, parts);
    assert.equal(h.records.at(-1).sha256, sha256(wire));
    assert.equal((await h.upstream("operation_send", { digest: composed.digest })).error?.code, "digest_unknown_or_expired");
    assert.equal(h.records.length, before + 1);
    assert.deepEqual(await filesUnder(h.spoolAt), []);
  }
});

test("the public gateway preserves every report part beyond the former request node limit", async (t) => {
  const h = await harness(t);
  const parts = manyParts(8192, 1);
  const prepared = await h.upstream("operation_compose", inlineArguments(h, parts));
  assert.ok(prepared.digest, JSON.stringify(prepared.error));
  const review = JSON.parse(await readFile(prepared.review_file.path, "utf8"));
  const payloads = new Map(parts.map(({ payload }) => [sha256(payload), JSON.stringify(payload)]));
  const wire = expectedSegments(review.request.body, payloads).join("");
  assert.deepEqual(JSON.parse(wire).definition.parts, parts);
  assert.equal(h.records.length, 0);
  const sent = await h.upstream("operation_send", { digest: prepared.digest });
  assert.equal(sent.http_status, 200);
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0].sha256, sha256(wire));
});

test("a review file that cannot be saved issues no digest and releases the held input", async (t) => {
  const h = await harness(t, { threshold: 32 });
  const folder = join(h.configuration.data_home, settings.data.downloads_directory, "fabric");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "573"), "blocked");
  const refused = await h.upstream("operation_compose", { id: operation, operation_sha256: h.operation_sha256, input: {
    "path:workspaceId": workspaceId, "path:reportId": reportId, "body:definition.parts": manyParts(1100, 1),
  } });
  assert.equal(refused.error?.code, "download_write_failed");
  assert.equal(refused.digest, undefined);
  assert.equal(h.records.length, 0);
  assert.deepEqual(await filesUnder(h.spoolAt), []);
});

test("the Azure SQL token gets the same verdict and the same bytes on the wire whether a text beside it is held in memory or spooled, and its placeholder text inside a spooled text is refused as it is in memory", async (t) => {
  const marker = { marker: "spotultra:sql-token", placeholder: "spotultra-sql-token-placeholder" };
  const input = (customData) => ({ "path:groupId": workspaceId, "path:reportId": reportId, "body:format": "PDF", "body:paginatedReportConfiguration.identities": [{ username: "user@example.com", identityBlob: { value: marker.marker }, customData }] });
  const outcomes = [];
  for (const threshold of [undefined, marker.marker.length - 1]) {
    const h = await harness(t, threshold === undefined ? {} : { threshold });
    const bodies = [];
    h.receiver.respond = (record, request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.once("end", () => { bodies.push(Buffer.concat(chunks).toString("utf8")); response.writeHead(202, { "content-type": "application/json" }); response.end(JSON.stringify({ id: "job", status: "NotStarted" })); });
    };
    const sha = (await h.upstream("operation_form", { id: "power-bi/207" })).operation_sha256;
    const composed = await h.upstream("operation_compose", { id: "power-bi/207", operation_sha256: sha, input: input("c".repeat(40)) });
    assert.equal(composed.code, undefined, JSON.stringify(composed));
    const sent = await h.upstream("operation_send", { digest: composed.digest, wait_for_completion: false });
    const smuggled = await h.upstream("operation_compose", { id: "power-bi/207", operation_sha256: sha, input: input(`${marker.placeholder}${"z".repeat(20)}`) });
    outcomes.push({ status: sent.http_status, body: bodies[0], smuggled: smuggled.code });
    assert.deepEqual(await filesUnder(h.spoolAt), []);
  }
  assert.equal(outcomes[0].status, 202);
  assert.ok(outcomes[0].body.includes(sqlToken) && !outcomes[0].body.includes(marker.placeholder));
  assert.equal(outcomes[0].smuggled, "sql_token_refused");
  assert.deepEqual(outcomes[1], outcomes[0]);
});

test("an XML text with a control character and a binary body that is not canonical base64 are refused with the codes they get in memory when they are spooled", async (t) => {
  const codes = [];
  for (const threshold of [undefined, 24]) {
    const h = await harness(t, threshold === undefined ? {} : { threshold });
    const compose = async (id, input) => {
      const sha = (await h.upstream("operation_form", { id })).operation_sha256;
      return (await h.upstream("operation_compose", { id, operation_sha256: sha, input })).code;
    };
    codes.push([
      await compose("onelake/11", { "path:workspaceGUID": workspaceId, "path:itemGUID": reportId, "path:itemRelativePath": "Files/data.csv", "body:QueryType": "SQL", "body:Expression": `SELECT \u0001 ${"s".repeat(40)}` }),
      await compose("fabric/258", { "path:workspaceId": workspaceId, "path:environmentId": reportId, "body:$root": `@@@@${"A".repeat(40)}` }),
    ]);
    assert.deepEqual(await filesUnder(h.spoolAt), []);
  }
  assert.deepEqual(codes[0], ["request_xml_invalid", "request_binary_invalid"]);
  assert.deepEqual(codes[1], codes[0]);
});

test("an opaque credential literal and a named binding produce identical reviews and wire bytes at both spool thresholds", async (t) => {
  const binding = "fixture-development-binding";
  const literal = '{"credentialData":[]}';
  const synthetic = "fixture-binding-value";
  const previous = process.env.SPOTULTRA_FIXTURE_SPOOL_BINDING;
  process.env.SPOTULTRA_FIXTURE_SPOOL_BINDING = synthetic;
  t.after(() => {
    if (previous === undefined) delete process.env.SPOTULTRA_FIXTURE_SPOOL_BINDING;
    else process.env.SPOTULTRA_FIXTURE_SPOOL_BINDING = previous;
  });
  for (const threshold of [undefined, 16]) {
    const h = await harness(t, { threshold, binding });
    const id = "power-bi/127";
    const form = await h.upstream("operation_form", { id });
    for (const credential of [literal, binding]) {
      const input = { "path:gatewayId": workspaceId, "path:datasourceId": reportId,
        "body:credentialDetails.credentials": credential, "body:credentialDetails.credentialType": "OAuth2",
        "body:credentialDetails.encryptedConnection": "Encrypted", "body:credentialDetails.encryptionAlgorithm": "None",
        "body:credentialDetails.privacyLevel": "Organizational", "body:credentialDetails.useCallerAADIdentity": true,
        "body:credentialDetails.useEndUserOAuth2Credentials": true };
      const composed = await h.upstream("operation_compose", { id, operation_sha256: form.operation_sha256, input });
      assert.equal(composed.code, undefined, JSON.stringify(composed));
      assert.deepEqual(composed.request.body.credentialDetails.credentials, credential === literal ? literal : { binding, redacted: true, decoded_bytes: Buffer.byteLength(synthetic) });
      let body;
      h.receiver.respond = (_record, request, response) => {
        const chunks = [];
        request.on("data", (chunk) => chunks.push(chunk));
        request.once("end", () => { body = JSON.parse(Buffer.concat(chunks)); response.writeHead(200); response.end(); });
      };
      await h.upstream("operation_send", { digest: composed.digest, wait_for_completion: false });
      assert.equal(body.credentialDetails.credentials, credential === literal ? literal : synthetic);
    }
  }
});

test("the gateway pages the review and confirms one upload run for 265 files", heavyTest, async (t) => {
  const h = await harness(t);
  const folder = "many";
  await mkdir(join(h.files, folder));
  const expected = [];
  for (let index = 0; index < 265; index++) {
    const file = folder + "/" + String(index).padStart(3, "0") + ".csv";
    const bytes = Buffer.from("file " + index);
    await writeFile(join(h.files, file), bytes);
    expected.push({ file, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  const received = [];
  h.receiver.respond = (record, request, response) => {
    if (record.method === "GET") {
      const workspace = { id: workspaceId, displayName: "Fixture", description: "Fixture workspace", type: "Workspace" };
      const item = { id: workspaceId, workspaceId, displayName: "Fixture lakehouse", description: "Fixture item", type: "Lakehouse" };
      const path = new URL(record.path, "http://localhost").pathname;
      if (!["/v1/workspaces", "/v1/workspaces/" + workspaceId + "/items"].includes(path)) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ value: [path === "/v1/workspaces" ? workspace : item] }));
      return;
    }
    const hash = createHash("sha256");
    request.on("data", (bytes) => hash.update(bytes));
    request.on("end", () => {
      received.push({ file: decodeURIComponent(new URL(record.path, "http://localhost").pathname).split("/").slice(3).join("/"), sha256: hash.digest("hex") });
      response.writeHead(201, { "x-ms-content-crc64": "AAAAAAAAAAA=" });
      response.end();
    });
  };
  const said = "upload every file in the folder many under its own path";
  const goal = { operations: ["onelake/15"], need: { said } };
  const root = "g1/body:$root";
  const identity = { from: "person", said: "use " + workspaceId, id: workspaceId };
  const answers = {
    [root]: { from: "person", said, set: { folder } },
    "g1/path_parameters:itemRelativePath": { from: "person", said, from_record: { set: root, member: "path" } },
    "g1/path_parameters:workspaceGUID": identity,
    "g1/path_parameters:itemGUID": identity,
  };
  const plan = await h.upstream("operation_plan", { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
  async function run(args) {
    let reply = await h.upstream("operation_run", args);
    while (reply.status === "running") {
      await new Promise((resolve) => setTimeout(resolve, 20));
      reply = await h.upstream("operation_run", { run_id: reply.run_id, status: true });
    }
    return reply;
  }
  const waiting = await run({ goal, answers, plan_sha256: plan.plan_sha256 });
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.stop));
  assert.equal(waiting.confirmation.requests, expected.length);
  const reviewed = [];
  while (reviewed.length < expected.length) {
    const offset = reviewed.length;
    const page = await h.upstream("operation_run", { run_id: waiting.run_id, read: { confirmation: true, offset, limit: 100 } });
    assert.equal(page.offset, offset);
    assert.equal(page.total, expected.length);
    assert.ok(page.writes.length > 0 && page.writes.length <= 100);
    reviewed.push(...page.writes.flatMap((write) => write.files));
    if (reviewed.length < expected.length) assert.equal(page.next_offset, reviewed.length);
  }
  assert.deepEqual(reviewed, expected);
  assert.deepEqual(received, []);
  const done = await run({ run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.deepEqual([done.run_id, done.status, done.counts?.records.completed], [waiting.run_id, "completed", expected.length], JSON.stringify(done.stop));
  assert.deepEqual(received, expected.map(({ file, sha256 }) => ({ file, sha256 })));
});
