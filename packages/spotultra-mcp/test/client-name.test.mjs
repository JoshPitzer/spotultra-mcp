import assert from "node:assert/strict";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { identifyClient } from "../dist/transports/stdio/serve.js";

test("the stdio server tells the application the name the client gives when it connects", async (t) => {
  const named = [];
  const server = identifyClient(new McpServer({ name: "client-name", version: "0.0.0" }), { identify: (name) => named.push(name) });
  const client = new Client({ name: "claude-code", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  for (let tries = 0; named.length === 0 && tries < 50; tries += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(named, ["claude-code"]);
});
