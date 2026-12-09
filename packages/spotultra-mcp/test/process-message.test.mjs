import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";
import { gatewayMessageProcessor } from "../dist/server/process-message.js";
import { SpoolingStdioTransport } from "../dist/transports/stdio/transport.js";

const gatewayTool = "gateway";
const call = (arguments_) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: gatewayTool, arguments: arguments_ } });

test("the processor restores the envelope before selecting retained strings and removes orphan tokens in order", async () => {
  const events = [];
  const contents = { tool: gatewayTool, method: "tools/call", outside: "query text" };
  const spool = {
    async take(path) { events.push(["take", path]); return contents[path]; },
    async remove(paths) { events.push(["remove", paths]); },
  };
  const message = call({ query: "outside", arguments: { nested: ["kept", { text: "unknown" }] } });
  message.params.name = "tool";
  message.method = "method";
  assert.deepEqual(await gatewayMessageProcessor(spool, gatewayTool)(message, ["tool", "method", "outside", "kept", "orphan"]), ["kept"]);
  assert.equal(message.params.name, gatewayTool);
  assert.equal(message.method, "tools/call");
  assert.equal(message.params.arguments.query, "query text");
  assert.deepEqual(message.params.arguments.arguments.nested, ["kept", { text: "unknown" }]);
  assert.deepEqual(events, [["take", "tool"], ["take", "method"], ["take", "outside"], ["remove", ["orphan"]]]);
});

test("other tools and methods restore strings even in the gateway-shaped argument region", async () => {
  for (const [name, method] of [["other", "tools/call"], [gatewayTool, "other"]]) {
    const message = call({ arguments: { value: "token" } });
    message.params.name = name;
    message.method = method;
    const spool = { async take() { return "content"; }, async remove(paths) { assert.deepEqual(paths, []); } };
    assert.deepEqual(await gatewayMessageProcessor(spool, gatewayTool)(message, ["token"]), []);
    assert.equal(message.params.arguments.arguments.value, "content");
  }
});

test("the argument region is read after awaited envelope restoration", async () => {
  const message = call({ arguments: { value: "old" } });
  message.params.name = "tool";
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const spool = {
    async take() { await gate; return gatewayTool; },
    async remove(paths) { assert.deepEqual(paths, []); },
  };
  const processing = gatewayMessageProcessor(spool, gatewayTool)(message, ["tool", "token"]);
  message.params.arguments.arguments = { value: "token" };
  release();
  assert.deepEqual(await processing, ["token"]);
  assert.equal(message.params.arguments.arguments.value, "token");
});

test("without tokens or a spool the processor leaves the message and token list intact", async () => {
  const message = call({ arguments: { value: "token" } });
  const before = structuredClone(message);
  const tokens = ["token"];
  assert.equal(await gatewayMessageProcessor(undefined, gatewayTool)(message, tokens), tokens);
  const empty = [];
  assert.equal(await gatewayMessageProcessor({ take() { assert.fail(); }, remove() { assert.fail(); } }, gatewayTool)(message, empty), empty);
  assert.deepEqual(message, before);
});

test("the transport awaits an injected processor before validation and delivery while pausing input", async () => {
  const stdin = new PassThrough();
  const events = [];
  let entered;
  const processing = new Promise((resolve) => { entered = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const transport = new SpoolingStdioTransport(stdin, new PassThrough(), undefined, { threshold_bytes: 1024, chunk_bytes: 64 }, async (message, tokens) => {
    events.push("processing");
    entered();
    await gate;
    message.method = "processed";
    return tokens;
  });
  const delivered = new Promise((resolve) => { transport.onmessage = (message) => { events.push(message.method); resolve(); }; });
  transport.onerror = (error) => assert.fail(error);
  await transport.start();
  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1 })}\n`);
  await processing;
  assert.equal(stdin.isPaused(), true);
  assert.deepEqual(events, ["processing"]);
  release();
  await delivered;
  assert.deepEqual(events, ["processing", "processed"]);
  await transport.close();
});
