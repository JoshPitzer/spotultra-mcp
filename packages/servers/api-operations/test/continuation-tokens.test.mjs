import assert from "node:assert/strict";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createApiOperationsServer } from "../dist/src/index.js";
import { corpusRuntime, json } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";

test("one Fabric inventory follows service-issued tokens on either side of 8 KiB and in larger paging links", async (t) => {
  let token;
  let mode;
  let requests;
  const api = await corpusRuntime(t, (address, init) => {
    const url = new URL(address);
    requests++;
    assert.equal(init.method, "GET");
    assert.equal(url.origin, "https://api.fabric.microsoft.com");
    assert.equal(url.pathname, "/v1/workspaces");
    const next = new URL(url);
    next.searchParams.set("continuationToken", token);
    const controls = mode === "link" ? { continuationUri: next.href } : { continuationToken: token };
    if (mode === "fallback") controls.continuationUri = "https://other.example/v1/workspaces?continuationToken=other";
    if (requests === 1) return json({ value: [{ id: guid(1), displayName: "Sales", description: "" }], ...controls });
    assert.equal(requests, 2);
    assert.equal(url.searchParams.get("continuationToken"), token);
    if (mode === "refused") return json({ errorCode: "RequestUriTooLong", message: "The service refused the paging URL." }, 414);
    return json({ value: [{ id: guid(2), displayName: "Finance", description: "" }], ...(mode === "repeated" ? controls : {}) });
  });
  const server = createApiOperationsServer(api);
  const client = new Client({ name: "paging-token-test", version: "0.0.0" });
  t.after(() => Promise.allSettled([client.close(), server.close()]));
  const [request, reply] = InMemoryTransport.createLinkedPair();
  await server.connect(reply);
  await client.connect(request);
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  const id = "fabric/106";
  const form = await call("operation_form", { id });
  const args = { id, operation_sha256: form.operation_sha256, input: {}, select: ["response:value[].displayName"] };
  const long = "財務+A/B=%&".repeat(4096);
  for ([mode, token] of [["token", "a".repeat(8192)], ["token", "a".repeat(8193)], ["token", long], ["link", long], ["fallback", long], ["refused", long], ["match", long], ["repeated", long]]) {
    requests = 0;
    const match = mode === "match" || mode === "repeated" ? { match: { path: args.select[0], equals: "Finance" } } : {};
    const result = await call("operation_call", { ...args, ...match });
    assert.equal(requests, 2, result.code);
    if (mode === "refused") {
      assert.equal(result.result_complete, false);
      assert.equal(result.page_error.http_status, 414);
      assert.equal(result.page_error.error_code, "RequestUriTooLong");
    } else if (mode === "repeated") {
      assert.equal(result.result_complete, false);
      assert.equal(result.page_error.code, "repeated_pagination_continuation");
    } else {
      assert.equal(result.result_complete, true);
      const expected = mode === "match" ? ["Finance"] : ["Sales", "Finance"];
      assert.deepEqual(result.response.data.value.map((record) => record.displayName), expected);
    }
  }
});
