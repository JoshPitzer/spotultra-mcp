import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { continuationControls, nextPageRequest } from "../dist/src/lifecycle/continuation.js";
import { trackingUrl } from "../dist/src/lifecycle/support.js";

const { lifecycle: limits } = JSON.parse(await readFile(new URL("../config/execution/settings.json", import.meta.url)));
const url = "https://api.fabric.microsoft.com/v1/items";
const original = { url, method: "GET", headers: {} };
const declaration = { collectionPath: "value", continuationTokenPath: "token", continuationUriPath: "link", tokenQueryParameter: "cursor" };
const long = "c".repeat(20000);
function next(body, spec = declaration, request = original, policy = limits) {
  return nextPageRequest(continuationControls(body, spec, policy), {}, spec, request, policy);
}

test("a long read-only POST cursor is carried in the body with the correct byte count", () => {
  const request = { url, method: "POST", headers: {}, body: JSON.stringify({ type: "Report" }) };
  const token = "項+/?=%".repeat(5000);
  const page = next({ token }, { collectionPath: "value", continuationTokenPath: "token", tokenBodyMember: "cursor" }, request);
  assert.deepEqual(JSON.parse(page.body), { type: "Report", cursor: token });
  assert.equal(page.url, url);
  assert.equal(page.headers["content-length"], String(Buffer.byteLength(page.body)));
});

test("the declared decode-and-quote transform keeps the full token and rejects malformed input", () => {
  const spec = { ...declaration, continuationMode: "token_only", tokenTransform: "url_decode_then_single_quote" };
  const encoded = long + "%2B+%E8%B2%A1";
  assert.equal(new URL(next({ token: encoded }, spec).url).searchParams.get("cursor"), "'" + long + "+ 財'");
  for (const bad of ["%", "%27", "%0A"]) assert.throws(() => next({ token: long + bad }, spec), { code: "invalid_continuation_token" });
});

test("paging link admission still checks the endpoint, names, and values", () => {
  const link = (query) => url + "?" + query;
  for (const address of ["https://other.example/v1/items", url + "/elsewhere"]) {
    assert.throws(() => next({ link: address + "?cursor=" + long }), { code: "cross_operation_continuation" });
  }
  for (const query of ["cursor=" + long + "&cursor=again", "cursor=%0A", "cursor="]) {
    assert.throws(() => next({ link: link(query) }), { code: "invalid_continuation_query" });
  }
  assert.throws(() => next({ link: link("cursor=" + long + "&other=1") }), { code: "undeclared_continuation_query" });
  assert.throws(() => next({ token: long + "\r" }), { code: "invalid_continuation_control" });
  const odata = { collectionPath: "value", continuationUriPath: "link" };
  assert.equal(next({ link: link("$skiptoken=" + long) }, odata).url, link("$skiptoken=" + long));
});

test("operation tracking and explicit caller paging bounds retain their independent policies", () => {
  assert.throws(() => trackingUrl(url + "?cursor=" + long, limits), { code: "unsafe_lifecycle_url" });
  assert.throws(() => next({ token: long }, declaration, original, { ...limits, max_continuation_token_bytes: 64 }), { code: "invalid_continuation_control" });
  assert.throws(() => next({ token: long }, declaration, original, { ...limits, max_continuation_uri_bytes: 512 }), { code: "unsafe_lifecycle_url" });
});
