import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createApiOperationsServer } from "../dist/src/index.js";
import { corpusRuntime, json } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";

test("one ordinary direct call collects and saves every workspace across record and page boundaries with a small preview", async (t) => {
  let pageSizes;
  let pagesRead;
  let count;
  const api = await corpusRuntime(t, (url) => {
    const token = new URL(String(url)).searchParams.get("continuationToken");
    assert.equal(token, pagesRead === 0 ? null : String(pagesRead));
    const size = pageSizes[pagesRead++];
    if (size === null) return json({ message: "Page unavailable" }, 503);
    const value = Array.from({ length: size }, () => {
      count += 1;
      return { id: guid(count), displayName: "Workspace " + count, description: "" };
    });
    return json({ value, ...(pagesRead < pageSizes.length ? { continuationToken: String(pagesRead) } : {}) });
  });
  const server = createApiOperationsServer(api);
  const client = new Client({ name: "paged-inventory-test", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0]?.text);
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  const id = "fabric/106";
  const form = await call("operation_form", { id });
  const select = ["response:value[].displayName"];
  const request = { id, operation_sha256: form.operation_sha256, input: {}, select, max_items: 1 };
  const onePerPage = Array(51).fill(1);
  const twoPerPage = [...Array(25).fill(2), 1];
  for (pageSizes of [[100, 25], [125, 0, 100], [101], [100, null], twoPerPage, onePerPage, [...onePerPage, null]]) {
    pagesRead = 0;
    count = 0;
    const result = await call("operation_call", request);
    assert.equal(pagesRead, pageSizes.length);
    const complete = !pageSizes.includes(null);
    assert.equal(result.pages_fetched, pageSizes.length - (complete ? 0 : 1));
    assert.equal(result.result_complete, complete);
    assert.equal(result.stop_reason, complete ? "end_of_results" : "page_refused");
    assert.deepEqual(result.items, { total: count, returned: 1 });
    assert.equal(result.response.data.value[0].displayName, "Workspace 1");
    if (complete) {
      const last = await call("operation_result", { result: result.result, select, offset: count - 1 });
      assert.equal(last.response.data.value[0].displayName, "Workspace " + count);
      assert.equal(pagesRead, pageSizes.length);
      const saved = [];
      for (const file of result.download.files) {
        const page = JSON.parse(await readFile(join(result.download.path, file), "utf8"));
        saved.push(...page.value.map((record) => record.displayName));
      }
      assert.deepEqual(saved, Array.from({ length: count }, (_, i) => "Workspace " + (i + 1)));
    } else {
      assert.ok(result.page_error);
    }
  }
});
