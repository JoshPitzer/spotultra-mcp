import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { queryServer } from "../dist/src/index.js";
import { context, errors, ids, tool, view } from "./support/config.mjs";
import { corpusRoot } from "./support/corpus.mjs";
import { csv, lost } from "./support/harness.mjs";

async function connected(t, { answer = () => csv("n\n1\n"), invocation = async () => context } = {}) {
  const home = await mkdtemp(join(tmpdir(), "query-server-"));
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.defer(() => rm(home, { recursive: true, force: true }));
  const started = await queryServer.start({ corpus_root: corpusRoot, downloads_root: join(home, "query"), uncertain_root: join(home, "runs"), invocation, credentials: { acquire: async () => "token" }, upstream_tools: { call: async () => answer() } });
  const client = new Client({ name: "query-test", version: "0.0.0" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await started.createServer().connect(far);
  await client.connect(near);
  cleanup.defer(async () => { await client.close(); await started.close(); });
  const call = async (args) => {
    const { isError, content } = await client.callTool({ name: tool.name, arguments: args });
    return { isError, text: content[0].text };
  };
  return { client, call };
}

const statement = { language: "sql", ...ids, query: "SELECT 1 AS n" };

test("the server offers the exposed definition, whose text states the configured page size", async (t) => {
  const { client } = await connected(t);
  const { tools: [listed, ...others] } = await client.listTools();
  assert.deepEqual(others, []);
  const { exposed_tool: exposed } = queryServer;
  assert.deepEqual([listed.name, listed.description, listed.inputSchema, listed.annotations], [exposed.name, exposed.description, exposed.input_schema, exposed.annotations]);
  assert.ok(exposed.input_schema.properties.limit.description.includes(String(view.default_rows)));
  assert.equal(JSON.stringify(exposed).includes(view.default_rows_marker), false);
});

test("a statement and a read are replies; a mix of the two is refused before anything is sent", async (t) => {
  let sent = 0;
  const { call } = await connected(t, { answer: () => { sent += 1; return csv("n\n1\n"); } });
  const run = await call(statement);
  assert.equal(run.isError, false);
  const { result } = JSON.parse(run.text);
  assert.deepEqual(JSON.parse((await call({ result })).text).rows, [["1"]]);
  for (const [args, named] of [
    [{ ...statement, result }, { conflicting: ["result", "language", "workspace", "resource", "query"] }],
    [{ result, retry_confirmation: result }, { conflicting: ["result", "retry_confirmation"] }],
    [{ language: "sql", query: "SELECT 1" }, { missing: ["workspace", "resource"] }],
    [{ limit: 5 }, { missing: ["language", "workspace", "resource", "query"] }],
  ]) {
    const { isError, text } = await call(args);
    assert.equal(isError, true);
    assert.deepEqual(JSON.parse(text), { error: { ...errors.form_invalid, ...named } });
  }
  assert.equal((await call({ ...statement, language: "other" })).isError, true);
  assert.equal(sent, 1);
});

test("an error names its code and message, with the retry question and confirmation beside it", async (t) => {
  const { call } = await connected(t, { answer: () => lost() });
  const { isError, text } = await call(statement);
  const reply = JSON.parse(text);
  assert.equal(isError, true);
  assert.deepEqual(Object.keys(reply).sort(), ["error", "retry_confirmation", "retry_question"]);
  assert.deepEqual([reply.error.code, reply.error.cause], [errors.outcome_unknown.code, "upstream_unavailable"]);
});

test("an account that cannot be established is refused, and an unexpected failure is not quoted", async (t) => {
  assert.equal(JSON.parse((await (await connected(t, { invocation: async () => ({}) })).call(statement)).text).error.code, errors.identity_invalid.code);
  const failed = await (await connected(t, { invocation: async () => { throw new Error("private detail"); } })).call(statement);
  assert.deepEqual(JSON.parse(failed.text), { error: errors.unavailable });
});

test("the server does not start without its downloads folder or the port to Microsoft's servers", async () => {
  await assert.rejects(queryServer.start({ corpus_root: corpusRoot, invocation: async () => context, credentials: {} }), { code: errors.roots_missing.code });
});
