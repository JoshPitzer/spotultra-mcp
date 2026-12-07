import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const topic = (name) => readFile(new URL(`../config/instructions/${name}.md`, import.meta.url), "utf8");

test("the REST API topic starts the search at the gateway, whose catalog_search holds the first page sized by limit", async () => {
  const text = await topic("servers/rest-api");
  assert.match(text, /covers the full request, including filtering and paging/u);
  assert.match(text, /2\. Find the operation\. The gateway's `search` with `server_id` `spotultra\/api-operations` and a `query` returns `operation_search`'s first page under `catalog_search` \(`limit` sets its size\), so start there/u);
  assert.match(text, /call `operation_search` yourself only to filter by `provider`, `effect`, `method` or `path`, or to follow a later page/u);
});

test("the REST API topic says a deprecated operation is left out of search and plans, still works when wanted, and shows its notice", async () => {
  assert.match(await topic("servers/rest-api"), /An operation Microsoft has announced it will retire is marked `deprecated`, with `retires_on`, `evidence` and the same `replaced_by` or `no_replacement`: search leaves it out of `items` and lists it under `deprecated_matches`, and a plan never chooses it\. Use a replacement instead\. Describe or call a deprecated operation only when the user wants that one; it still works, and `operation_describe`, `operation_compose`, `operation_send` and `operation_call` show its `deprecated` notice, which you tell the user\./u);
});

test("the discover topic says limit sets the size of the catalog_search page", async () => {
  assert.match(await topic("calling/discover"), /`catalog_search` also holds that search's first page, with `limit` setting its size/u);
});

test("the describe-and-call topic describes several tools at once and says a call without a matching digest sends nothing and returns the description", async () => {
  const text = await topic("calling/describe-and-call");
  assert.match(text, /`"tools": \["<tool>", "<tool>"\]` in place of `tool`: the reply lists each with its own `schema_sha256`/u);
  assert.match(text, /A call with no digest, or with one that no longer matches, sends nothing/u);
  assert.match(text, /`call_sent: false`, `reason` \(`schema_required` or `schema_changed`\) and the new `schema_sha256`/u);
  assert.match(text, /the gateway never replays a call/u);
  assert.doesNotMatch(text, /If the gateway says the schema changed, describe again/u);
});

test("the call troubleshooting table reads call_sent false as nothing sent, with the description to call from", async () => {
  const text = await topic("troubleshooting/calls");
  assert.match(text, /\| `call_sent: false` with `reason` `schema_required` or `schema_changed` \|/u);
  assert.match(text, /Nothing was sent\. The reply is the current description: check the arguments against it and call once with its `schema_sha256`\./u);
  assert.doesNotMatch(text, /^\| `schema_changed` \|/mu);
});
