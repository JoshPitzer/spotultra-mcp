import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { clientWaitLimit } from "../dist/composition/authored.js";
import { identifyClient } from "../dist/transports/stdio/serve.js";

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));

test("the stdio server tells the application the name the client gives when it connects", async (t) => {
  let identified;
  const named = new Promise((resolve) => { identified = resolve; });
  const server = identifyClient(new McpServer({ name: "client-name", version: "0.0.0" }), { identify: identified });
  const client = new Client({ name: "claude-code", version: "0.0.0" });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  assert.equal(await named, "claude-code");
});

test("the wait limit is the connected client's own from client_wait_ms, and none for a client not named there or not yet known", () => {
  const waits = settings.authored_composition.client_wait_ms;
  const [named] = Object.keys(waits);
  assert.equal(clientWaitLimit(waits, () => named)(), waits[named]);
  assert.equal(clientWaitLimit(waits, () => "other-client")(), undefined);
  assert.equal(clientWaitLimit(waits, () => undefined)(), undefined);
  assert.equal(clientWaitLimit(waits, () => "toString")(), undefined);
});
