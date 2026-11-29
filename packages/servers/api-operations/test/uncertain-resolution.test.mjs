import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createApiOperationsServer } from "../dist/src/index.js";
import { context, corpusRuntime, json } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";

async function tools(t, fetch, extra = {}) {
  const api = await corpusRuntime(t, fetch, extra);
  const server = createApiOperationsServer(api), client = new Client({ name: "uncertain-write-test", version: "0.0.0" });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  await client.connect(c);
  t.after(() => Promise.allSettled([client.close(), server.close()]));
  const call = async (name, args) => {
    const reply = await client.callTool({ name, arguments: args });
    return reply.structuredContent ?? JSON.parse(reply.content[0].text);
  };
  async function prepare(id, input, choice = {}) {
    const form = await call("operation_form", { id });
    return call("operation_compose", { id, operation_sha256: form.operation_sha256, input, ...choice });
  }
  return { prepare, send: (digest, options = {}) => call("operation_send", { digest, ...options }), close: () => api.close() };
}

const job = "fabric/196";
const input = { "path:workspaceId": guid(1), "path:dataBuildToolJobId": guid(2) };

test("a lost job-start reply remains protected across the old cutoff and restart, and a specific informed retry sends once", async (t) => {
  let now = Date.now(), writes = 0;
  t.mock.method(Date, "now", () => now);
  const runs = await mkdtemp(join(tmpdir(), "uncertain-job-"));
  t.after(() => rm(runs, { recursive: true, force: true }));
  const fetch = (url, init) => {
    assert.equal(init.method, "POST");
    writes++;
    if (writes === 1) throw new Error("reply lost after accepting job");
    return json(undefined, 202, { location: String(url) + "/" + guid(4), "retry-after": "1" });
  };
  const first = await tools(t, fetch, { runs_root: runs });
  const lost = await first.send((await first.prepare(job, input)).digest);
  assert.equal(lost.outcome_uncertain, true);
  assert.ok(lost.retry_confirmation);
  await first.close();
  now += 86400000;
  const identity = { ...context };
  const second = await tools(t, fetch, { runs_root: runs, invocation: async () => ({ ...identity }) });
  const pending = await second.prepare(job, input);
  assert.equal(pending.error.code, "write_outcome_uncertain");
  assert.equal(pending.retry_confirmation, lost.retry_confirmation);
  assert.match(pending.retry_question, /twice/);
  const choice = { retry_confirmation: pending.retry_confirmation };
  identity.account_id = "other";
  assert.equal((await second.prepare(job, input, choice)).error.code, "retry_confirmation_invalid");
  identity.account_id = context.account_id;
  assert.equal((await second.prepare(job, { ...input, "path:dataBuildToolJobId": guid(3) }, choice)).error.code, "retry_confirmation_invalid");
  const reviews = await Promise.all([second.prepare(job, input, choice), second.prepare(job, input, choice)]);
  assert.ok(reviews.every((r) => r.digest && r.retry_warning));
  assert.equal(writes, 1);
  const sends = await Promise.all(reviews.map((r) => second.send(r.digest, { wait_for_completion: false })));
  assert.equal(sends.filter((r) => r.http_status === 202 && !r.error).length, 1);
  assert.equal(writes, 2);
  assert.equal((await second.prepare(job, input, choice)).error.code, "retry_confirmation_invalid");
});

test("a Fabric acceptance with a tracking location follows the original job even if its reply body is lost", async (t) => {
  const calls = [];
  const api = await tools(t, (url, init) => {
    calls.push(init.method);
    if (init.method === "POST") return new Response(new ReadableStream({ start(controller) { controller.error(new Error("lost")); } }), {
      status: 202, headers: { location: String(url) + "/" + guid(4), "retry-after": "0" },
    });
    assert.ok(String(url).endsWith("/instances/" + guid(4)));
    return json({ id: guid(4), itemId: guid(2), status: "Completed", jobType: "Execute", invokeType: "Manual" });
  });
  const result = await api.send((await api.prepare(job, input)).digest);
  assert.equal(result.outcome, "completed", JSON.stringify(result));
  assert.deepEqual(calls, ["POST", "GET"]);
});

test("a definitive refusal permits a fresh authorized request immediately", async (t) => {
  let writes = 0;
  const api = await tools(t, (url) => ++writes === 1 ? json({ errorCode: "InvalidRequest", message: "Job not accepted" }, 400)
    : json(undefined, 202, { location: String(url) + "/" + guid(4) }));
  const rejected = await api.send((await api.prepare(job, input)).digest);
  assert.equal(rejected.http_status, 400);
  assert.equal(rejected.retry_confirmation, undefined);
  const fresh = await api.prepare(job, input);
  assert.ok(fresh.digest);
  assert.equal(writes, 1);
  assert.equal((await api.send(fresh.digest, { wait_for_completion: false })).http_status, 202);
});

for (const initiallyVisible of [true, false]) {
  test("correlated refresh evidence verifies the original without another write, initially visible=" + initiallyVisible, async (t) => {
    let visible = initiallyVisible, writes = 0, reads = 0;
    const refresh = "power-bi/184", args = { "path:groupId": guid(1), "path:datasetId": guid(2) };
    const api = await tools(t, (url, init) => {
      if (init.method === "POST") { writes++; return json({ error: { code: "Unavailable" } }, 503, { "x-ms-request-id": guid(4) }); }
      assert.equal(init.method, "GET");
      assert.equal(new URL(url).pathname, "/v1.0/myorg/groups/" + guid(1) + "/datasets/" + guid(2) + "/refreshes/" + guid(4));
      reads++;
      return visible ? json({ status: "Completed" }) : json({ error: { code: "NotFound" } }, 404);
    });
    const first = await api.send((await api.prepare(refresh, args)).digest);
    if (initiallyVisible) {
      assert.equal(first.earlier_write_verified, true, JSON.stringify(first));
      assert.equal(first.outcome, "completed");
    } else {
      assert.equal(first.http_status, 503);
      assert.ok(first.retry_confirmation);
      assert.equal((await api.prepare(refresh, args)).error.code, "write_outcome_uncertain");
      visible = true;
      const recovered = await api.prepare(refresh, args);
      assert.equal(recovered.earlier_write_verified, true, JSON.stringify(recovered));
      assert.equal(recovered.outcome, "completed");
      assert.equal(recovered.digest, undefined);
    }
    assert.ok(reads >= 1);
    assert.equal(writes, 1);
  });
}

test("a pending or throttled evidence read returns after one check and never resends the write", async (t) => {
  const args = { "path:groupId": guid(1), "path:datasetId": guid(2) };
  for (const status of [202, 429]) {
    const calls = [];
    const api = await tools(t, (_url, init) => {
      calls.push(init.method);
      if (init.method === "POST") return json({ error: { code: "Unavailable" } }, 503, { "x-ms-request-id": guid(4) });
      if (calls.length > 2) return json({ status: "Completed" });
      return json(status === 202 ? { status: "InProgress" } : { error: { code: "Throttled" } }, status, { "retry-after": "1" });
    });
    const answer = await api.send((await api.prepare("power-bi/184", args)).digest);
    assert.deepEqual(calls, ["POST", "GET"]);
    if (status === 202) {
      assert.equal(answer.earlier_write_verified, true);
      assert.equal(answer.outcome, "in_progress");
      assert.ok(answer.resume_token);
    } else {
      assert.equal(answer.http_status, 503);
      assert.ok(answer.retry_question);
    }
  }
});

test("newly visible evidence prevents even a previously authorized repeat", async (t) => {
  let visible = false, writes = 0;
  const args = { "path:groupId": guid(1), "path:datasetId": guid(2) };
  const api = await tools(t, (_url, init) => {
    if (init.method === "POST") { writes++; return json({}, 503, { "x-ms-request-id": guid(4) }); }
    return visible ? json({ status: "Completed" }) : json({}, 404);
  });
  const first = await api.send((await api.prepare("power-bi/184", args)).digest);
  const retry = await api.prepare("power-bi/184", args, { retry_confirmation: first.retry_confirmation });
  assert.ok(retry.digest);
  visible = true;
  const observed = await api.send(retry.digest);
  assert.equal(observed.outcome, "completed");
  assert.equal(observed.earlier_write_verified, true);
  assert.equal(writes, 1);
});
