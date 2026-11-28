import assert from "node:assert/strict";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createApiOperationsServer } from "../dist/src/index.js";
import { corpusRuntime, json } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";

test("a reviewed definition can be read and copied a day later after the source changes", async (t) => {
  const start = Date.now();
  let elapsed = 0;
  t.mock.method(Date, "now", () => start + elapsed);
  const reviewed = { format: "PBIR-Legacy", parts: [{ path: "report.json", payload: Buffer.from("reviewed").toString("base64"), payloadType: "InlineBase64" }] };
  let source = reviewed;
  let reads = 0;
  const sentDefinitions = [];
  const runtime = await corpusRuntime(t, async (address, init) => {
    if (new URL(address).pathname.endsWith("/getDefinition")) {
      reads++;
      return json({ definition: source });
    }
    assert.equal(new URL(address).pathname, "/v1/workspaces/" + guid(2) + "/items");
    sentDefinitions.push(JSON.parse(await new Response(init.body).text()).definition);
    return json({ id: guid(4), displayName: "Sales copy", type: "Report", workspaceId: guid(2) }, 201);
  });
  const server = createApiOperationsServer(runtime);
  const client = new Client({ name: "saved-result-test", version: "0.0.0" });
  t.after(() => Promise.allSettled([client.close(), server.close()]));
  const [requests, replies] = InMemoryTransport.createLinkedPair();
  await server.connect(replies);
  await client.connect(requests);
  async function call(name, args) {
    const reply = await client.callTool({ name, arguments: args });
    return reply.structuredContent ?? JSON.parse(reply.content[0].text);
  }
  async function operation(id) {
    return { id, operation_sha256: (await call("operation_form", { id })).operation_sha256 };
  }
  const select = ["response:definition.parts[].path"];
  const { result } = await call("operation_call", {
    ...await operation("fabric/365"), input: { "path:workspaceId": guid(1), "path:itemId": guid(3) }, select,
  });
  assert.ok(result);
  source = { ...reviewed, parts: [{ ...reviewed.parts[0], path: "revised.json", payload: Buffer.from("edited").toString("base64") }] };
  for (elapsed of [3599000, 3600000, 86400000]) {
    const saved = await call("operation_result", { result, select });
    assert.deepEqual(saved.response?.data.definition.parts, reviewed.parts.map(({ path }) => ({ path })), JSON.stringify(saved.error));
  }
  const composed = await call("operation_compose", {
    ...await operation("fabric/344"), input: { "path:workspaceId": guid(2), "body:displayName": "Sales copy", "body:type": "Report" }, from_result: {
      "body:definition.format": { result, path: "response:definition.format" },
      "body:definition.parts": { result, path: "response:definition.parts" },
    },
  });
  assert.ok(composed.digest, JSON.stringify(composed));
  const sent = await call("operation_send", { digest: composed.digest });
  assert.equal(sent.error, undefined);
  assert.equal(reads, 1);
  assert.deepEqual(sentDefinitions, [reviewed]);
});
