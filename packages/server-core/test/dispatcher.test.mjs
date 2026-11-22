import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { Agent } from "undici";

const settings = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../config/execution/transport.json", import.meta.url), "utf8"));

async function slowServer(t, delay) {
  const server = createServer((_request, response) => setTimeout(() => response.end("answered"), delay));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/`;
}

test("Node's fetch takes an undici Agent as its dispatcher and honours its header limit", async (t) => {
  const url = await slowServer(t, 2500);
  const strict = new Agent({ headersTimeout: 1000, bodyTimeout: 1000 });
  t.after(() => strict.close());
  await assert.rejects(fetch(url, { dispatcher: strict }), (error) => error.cause?.code === "UND_ERR_HEADERS_TIMEOUT");
  const open = new Agent({ headersTimeout: settings.no_time_limit, bodyTimeout: settings.no_time_limit });
  t.after(() => open.close());
  const response = await fetch(url, { dispatcher: open });
  assert.equal(await response.text(), "answered");
});
