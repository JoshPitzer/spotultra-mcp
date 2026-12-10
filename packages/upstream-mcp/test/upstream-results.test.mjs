import assert from "node:assert/strict";
import test from "node:test";
import { Client, SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import { GatewayError } from "@spotultra/gateway-core";
import { UpstreamClient, withoutNullOptionalFields } from "../dist/clients/results.js";
import { upstreamError } from "../dist/lifecycle/errors.js";

const toolDefinition = { name: "getSchema", inputSchema: { type: "object" } };

function nullFieldResult(isError, text) {
  return {
    content: [{ type: "text", text, data: null, mimeType: null, resource: null, annotations: null }],
    isError,
  };
}

function fakeUpstream(callResult) {
  const transport = {
    async start() {},
    async close() { transport.onclose?.(); },
    async send(message) {
      if (message.id === undefined) return;
      const reply = (body) => queueMicrotask(() => transport.onmessage?.({ jsonrpc: "2.0", id: message.id, ...body }));
      if (message.method === "initialize") {
        reply({ result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1.0.0" } } });
      } else if (message.method === "tools/call") {
        reply({ result: callResult });
      } else {
        reply({ error: { code: -32601, message: "Method not found" } });
      }
    },
  };
  return transport;
}

async function call(ClientClass, callResult) {
  const client = new ClientClass({ name: "test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(fakeUpstream(callResult));
  try {
    return await client.callTool({ name: toolDefinition.name, arguments: {} }, { toolDefinition });
  } finally {
    await client.close();
  }
}

test("the plain SDK client rejects tool results whose optional content fields are null", async () => {
  await assert.rejects(call(Client, nullFieldResult(true, "Database is empty")), (error) => {
    assert.ok(error instanceof SdkError);
    assert.equal(error.code, SdkErrorCode.InvalidResult);
    return true;
  });
});

for (const [label, isError, text] of [["an error", true, "Your SKU is not supported for this action"], ["a success", false, "## TABLES\n### `StormEvents`"]]) {
  test(`${label} tool result with null optional content fields is accepted with those fields absent`, async () => {
    const result = await call(UpstreamClient, nullFieldResult(isError, text));
    assert.deepEqual(result.content, [{ type: "text", text }]);
    assert.equal(result.isError, isError);
  });
}

test("null removal keeps non-null fields and leaves clean results untouched", () => {
  const annotations = { audience: ["user"], priority: 1 };
  const raw = {
    _meta: null,
    content: [
      { type: "text", text: "kept", annotations, _meta: null },
      { type: "image", data: "aGk=", mimeType: "image/png", annotations: null },
    ],
    isError: false,
    structuredContent: { rows: 1 },
  };
  assert.deepEqual(withoutNullOptionalFields(raw), {
    content: [
      { type: "text", text: "kept", annotations },
      { type: "image", data: "aGk=", mimeType: "image/png" },
    ],
    isError: false,
    structuredContent: { rows: 1 },
  });
  assert.equal(raw._meta, null, "the received message is not mutated");
  const clean = { content: [{ type: "text", text: "clean" }], isError: false };
  assert.equal(withoutNullOptionalFields(clean), clean);
  const other = { tools: [], _meta: null };
  assert.equal(withoutNullOptionalFields(other), other, "results without a content array are not touched");
});

test("null removal does not make otherwise invalid content valid", async () => {
  const result = { content: [{ type: "text", text: null, annotations: null }], isError: false };
  await assert.rejects(call(UpstreamClient, result), (error) => error instanceof SdkError && error.code === SdkErrorCode.InvalidResult);
});

test("an SDK result-validation failure maps to a distinct result error that names the failure", () => {
  const error = upstreamError(new SdkError(SdkErrorCode.InvalidResult, "Invalid result for tools/call: content.0 Invalid input"), "request");
  assert.ok(error instanceof GatewayError);
  assert.equal(error.code, "upstream_result_invalid");
  assert.deepEqual(error.details, { sdk_code: "INVALID_RESULT", sdk_message: "Invalid result for tools/call: content.0 Invalid input" });
});

test("unrecognised upstream errors keep their identity in the error details", () => {
  const sdk = upstreamError(new SdkError(SdkErrorCode.NotConnected, "Not connected"), "request");
  assert.equal(sdk.code, "upstream_unavailable");
  assert.deepEqual(sdk.details, { sdk_code: SdkErrorCode.NotConnected, sdk_message: "Not connected" });

  const plain = upstreamError(new TypeError("fetch failed"), "request");
  assert.equal(plain.code, "upstream_unavailable");
  assert.deepEqual(plain.details, { error_name: "TypeError", error_message: "fetch failed" });

  const long = upstreamError(new Error("x".repeat(5000)), "request");
  assert.equal(long.details.error_message.length, 2000);

  assert.equal(upstreamError("not an error", "request").details, undefined);
});
