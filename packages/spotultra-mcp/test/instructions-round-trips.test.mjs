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

test("the REST API topic says a saved file's name is kept short and Windows-safe, with the service's name given when it changed", async () => {
  assert.match(await topic("servers/rest-api"), /A file name the service gave is kept short and free of characters Windows cannot store; when it had to change, the `download` also gives the service's name as `original_filename`, so tell the user both\./u);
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
