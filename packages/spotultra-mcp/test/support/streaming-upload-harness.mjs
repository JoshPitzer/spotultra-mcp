import { gatewayMessageProcessor } from "../../dist/server/process-message.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { filesUnder } from "./streaming-upload-measurements.mjs";

const providerOrigins = new Set(["https://api.fabric.microsoft.com", "https://api.powerbi.com", "https://api.onelake.fabric.microsoft.com", "https://onelake.table.fabric.microsoft.com", "https://graph.microsoft.com"]);

export function createStreamingUploadHarness({ loadConfiguration, createApplication, createGatewayServer, SpoolingStdioTransport, callServices, serveStdio, spoolFolder, cliUrl, settings, corpus, operation }) {
  return async function harness(t, { threshold, ceiling, binding } = {}) {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-streaming-")));
    const loaded = await loadConfiguration(cliUrl, { home: join(directory, "state"), data_home: join(directory, "spotultra-data"), profile: join(directory, "profile.json") });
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
      transport: new SpoolingStdioTransport(stdin, stdout, application.spool, spoolSettings, gatewayMessageProcessor(application.spool, settings.tool.name)),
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
    async function describedDigest(tool) {
      const found = await gateway({ mode: "search", server: "spotultra/api-operations", tool, detail_level: "full" });
      return found.servers[0].tools.find((entry) => entry.tool === tool).schema_sha256;
    }
    async function called(tool, args, pieces) {
      if (!digests.has(tool)) digests.set(tool, await describedDigest(tool));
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
      if (!digests.has(tool)) digests.set(tool, await describedDigest(tool));
      return digests.get(tool);
    }
    const form = await upstream("operation_form", { id: operation });
    const h = { describedDigest, configuration, files, spoolAt, records, receiver, handed, written, gateway, called, upstream, send, write, stdin, answersTo, holdPrivate, schemaOf, operation_sha256: form.operation_sha256 };
    return h;
  };
}
