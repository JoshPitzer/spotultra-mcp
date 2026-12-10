import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const topic = (name) => readFile(new URL(`../config/instructions/${name}.md`, import.meta.url), "utf8");

test("the REST API topic starts the search at the gateway's operations mode, which takes query, path, domain and method and returns every match unless limited", async () => {
  const text = await topic("servers/rest-api");
  assert.match(text, /covers the full request, including filtering and paging/u);
  assert.match(text, /2\. Find the operation\. Start with the gateway's `operations` mode: it runs `operation_search` with at least one of `query`, `path`, `domain` and `method`, and returns every match unless `limit` is given \(`offset` pages on\)/u);
  assert.match(text, /call `operation_search` yourself only to filter by `provider`, `area` or `effect`/u);
});

test("the REST API topic says a deprecated response member is not relied on and how a replacement maps to a catalog id", async () => {
  const text = await topic("servers/rest-api");
  assert.match(text, /A response member in the described contract may carry `deprecated`, meaning Microsoft no longer fills it or will remove it; `reason` explains why\. Do not rely on a deprecated field's value\./u);
  assert.match(text, /A request field may carry `deprecated` too, meaning Microsoft ignores it or will stop accepting it: `operation_form` shows it on the field, a plan shows it on the input, and `operation_call` lists every deprecated field a request sends under `deprecated_inputs`\. Leave such a field out, and never tell the person that what it would change took effect\./u);
  assert.match(text, /When `replacements` is present, each entry names an operation to use instead, by its contract `plane` and `spotultra_id`: for a response field one that returns that data, for a request field one that makes that change; its catalog `id` is the `provider` that `operation_search` shows beside that `plane`, then `\/` and the `spotultra_id` \(for example `power-bi\/52`\)\./u);
});

test("the REST API topic says a deprecated value is still accepted, explains its reason and points to its replacement", async () => {
  assert.match(await topic("servers/rest-api"), /Values a field offers, in `operation_form` and in a plan, may come with `deprecated_values` beside the current ones, and `operation_describe` lists them under `deprecated_values` by the `enum_ref` the contract's fields use: each is a value Microsoft is retiring that is still accepted and may still appear in results, its `reason` explains why, and when it names a `replacement`, choose that value instead whenever you pick a value yourself\./u);
});

test("the REST API topic says a saved file's name is kept short and Windows-safe, with the service's name given when it changed", async () => {
  assert.match(await topic("servers/rest-api"), /A file name the service gave is kept short and free of characters Windows cannot store; when it had to change, the `download` also gives the service's name as `original_filename`, so tell the user both\./u);
});

test("the REST API topic says a deprecated operation is left out of search and plans, still works when wanted, and shows its notice", async () => {
  assert.match(await topic("servers/rest-api"), /An operation Microsoft has announced it will retire is marked `deprecated`, with `retires_on`, `evidence` and the same `replaced_by` or `no_replacement`: search leaves it out of `items` and lists it under `deprecated_matches`, and a plan never chooses it\. Use a replacement instead\. Describe or call a deprecated operation only when the user wants that one; it still works, and `operation_describe` and `operation_call` show its `deprecated` notice, which you tell the user\./u);
});

test("the discover topic says server and tool are like matches, names is the default detail level and limit counts tools", async () => {
  const text = await topic("calling/discover");
  assert.match(text, /`server` and `tool` are always "like" matches: case-insensitive, any part of the text, ignoring `-`, `_`, spaces and punctuation/u);
  assert.match(text, /`names` \(the default\)/u);
  assert.match(text, /Tools are counted, not servers/u);
  assert.match(text, /\{ "mode": "operations", "query": "list workspaces", "limit": 10 \}/u);
});

test("the describe-and-call topic gets schemas from a full search and says a call without a matching digest sends nothing and returns the description", async () => {
  const text = await topic("calling/describe-and-call");
  assert.match(text, /\{ "mode": "search", "server": "<server_id>", "tool": "<tool>", "detail_level": "full" \}/u);
  assert.match(text, /one search with `server` and no `tool` returns them all, each with its own `schema_sha256`/u);
  assert.match(text, /A read-only tool \(`readOnlyHint`\) needs no digest[\s\S]*For any other tool, a call with no digest, or with one that no longer matches, sends nothing/u);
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
