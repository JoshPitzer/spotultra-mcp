import assert from "node:assert/strict";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { executorSettings } from "@spotultra/server-core";
import { createApiOperationsServer } from "../dist/src/index.js";
import { corpusRuntime, json } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";

test("a single Fabric getDefinition call returns the result when check 1801 succeeds", async (t) => {
  t.mock.property(executorSettings.lifecycle, "default_delay_ms", 0);
  const workspace = guid(1);
  const model = guid(2);
  const operation = guid(3);
  const statusPath = "/v1/operations/" + operation;
  const definition = { parts: [{ path: "model.bim", payload: "e30=", payloadType: "InlineBase64" }] };
  let starts = 0;
  let checks = 0;
  let results = 0;
  const api = await corpusRuntime(t, (url, init) => {
    const path = new URL(url).pathname;
    if (path === `/v1/workspaces/${workspace}/semanticModels/${model}/getDefinition`) {
      assert.equal(init.method, "POST");
      starts++;
      return json(undefined, 202, { "x-ms-operation-id": operation });
    }
    assert.equal(init.method, "GET");
    if (path === statusPath) return json({ status: ++checks < 1801 ? "Running" : "Succeeded" });
    assert.equal(path, statusPath + "/result");
    results++;
    return json({ definition });
  });
  const server = createApiOperationsServer(api);
  const client = new Client({ name: "long-wait-test", version: "0.0.0" });
  t.after(() => Promise.allSettled([client.close(), server.close()]));
  const [request, reply] = InMemoryTransport.createLinkedPair();
  await server.connect(reply);
  await client.connect(request);
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0]?.text);
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  const id = "fabric/586";
  const form = await call("operation_form", { id });
  const result = await call("operation_call", { id, operation_sha256: form.operation_sha256, input: { "path:workspaceId": workspace, "path:semanticModelId": model } });
  assert.equal(result.result_complete, true, JSON.stringify(result).slice(0, 600));
  assert.deepEqual([starts, checks, results], [1, 1801, 1]);
  assert.equal(result.polls_fetched, checks);
  assert.deepEqual(result.response.data.definition, definition);
});
