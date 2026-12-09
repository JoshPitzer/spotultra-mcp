import assert from "node:assert/strict";
import test from "node:test";
import { json } from "../../../../test/support/http-response.mjs";
import { json as fixtureJson } from "./support/fixtures.mjs";
import { json as corpusJson } from "./support/corpus.mjs";

test("shared HTTP fixture preserves empty bodies and status defaults", async () => {
  const response = json();
  assert.equal(response.status, 200);
  assert.equal(response.body, null);
  assert.equal(response.headers.get("content-type"), null);
  assert.equal(await response.text(), "");
  const empty = json(undefined, 204, { "x-fixture": "empty" });
  assert.equal(empty.status, 204);
  assert.equal(empty.body, null);
  assert.equal(empty.headers.get("x-fixture"), "empty");
  assert.equal(json(undefined, 200, { "content-type": "custom/empty" }).headers.get("content-type"), "custom/empty");
});

test("shared HTTP fixture preserves JSON bytes, status, and caller headers", async () => {
  const body = { text: "café", nested: [null, true, 3], omitted: undefined };
  const response = json(body);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new TextEncoder().encode(JSON.stringify(body)));
  const custom = json(null, 202, { "content-type": "custom/json", "x-fixture": "present" });
  assert.equal(custom.status, 202);
  assert.equal(custom.headers.get("content-type"), "custom/json");
  assert.equal(custom.headers.get("x-fixture"), "present");
  assert.equal(await custom.text(), "null");
});

test("API fixture and corpus entry points re-export the shared HTTP fixture", () => {
  assert.equal(fixtureJson, json);
  assert.equal(corpusJson, json);
});
