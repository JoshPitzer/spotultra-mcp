import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectApiOperations, decodeToolReply } from "./support/public-api.mjs";
import { context, corpusRuntime, json } from "./support/corpus.mjs";
import { guid } from "./support/builders.mjs";

async function tools(t, fetch, extra = {}) {
  const api = await corpusRuntime(t, fetch, extra);
  const client = await connectApiOperations(t, api, { name: "uncertain-write-test", version: "0.0.0" });
  const call = async (name, args) => {
    const reply = await client.callTool({ name, arguments: args });
    return decodeToolReply(reply);
  };
  async function send(id, input, options = {}) {
    await call("operation_form", { id });
    return call("operation_call", { id, input, ...options });
  }
  return { send, close: () => api.close() };
}

const job = "fabric/196";
const input = { "path:workspaceId": guid(1), "path:dataBuildToolJobId": guid(2) };

test("a lost job-start reply remains protected across the old cutoff and restart, and a specific informed retry sends once", async (t) => {
  let now = Date.now(), writes = 0;
  t.mock.method(Date, "now", () => now);
  const runs = await mkdtemp(join(tmpdir(), "uncertain-job-"));
  const fetch = (url, init) => {
    assert.equal(init.method, "POST");
    writes++;
    if (writes === 1) throw new Error("reply lost after accepting job");
    return json(undefined, 202, { location: String(url) + "/" + guid(4), "retry-after": "1" });
  };
  const first = await tools(t, fetch, { runs_root: runs });
  const lost = await first.send(job, input);
  assert.equal(lost.outcome_uncertain, true);
  assert.ok(lost.retry_confirmation);
  await first.close();
  now += 86400000;
  const identity = { ...context };
  const second = await tools(t, fetch, { runs_root: runs, invocation: async () => ({ ...identity }) });
  t.after(() => rm(runs, { recursive: true, force: true }));
  const pending = await second.send(job, input);
  assert.equal(pending.error.code, "write_outcome_uncertain");
  assert.equal(pending.retry_confirmation, lost.retry_confirmation);
  assert.match(pending.retry_question, /twice/);
  const choice = { retry_confirmation: pending.retry_confirmation };
  identity.account_id = "other";
  assert.equal((await second.send(job, input, choice)).error.code, "retry_confirmation_invalid");
  identity.account_id = context.account_id;
  assert.equal((await second.send(job, { ...input, "path:dataBuildToolJobId": guid(3) }, choice)).error.code, "retry_confirmation_invalid");
  assert.equal(writes, 1);
  const retry = { ...choice, wait_for_completion: false };
  const sends = await Promise.all([second.send(job, input, retry), second.send(job, input, retry)]);
  assert.equal(sends.filter((r) => r.http_status === 202 && !r.error).length, 1);
  assert.equal(writes, 2);
  assert.equal((await second.send(job, input, choice)).error.code, "retry_confirmation_invalid");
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
  const result = await api.send(job, input);
  assert.equal(result.outcome, "completed", JSON.stringify(result));
  assert.deepEqual(calls, ["POST", "GET"]);
});

test("an accepted refresh is followed by the ID in its header, with or without a Location, even if its reply body is lost", async (t) => {
  const args = { "path:groupId": guid(1), "path:datasetId": guid(2) };
  for (const located of [false, true]) {
    const calls = [];
    const api = await tools(t, (url, init) => {
      calls.push(init.method);
      if (init.method === "POST") return new Response(new ReadableStream({ start(controller) { controller.error(new Error("lost")); } }), {
        status: 202, headers: { requestid: guid(4), ...(located ? { location: String(url) + "/" + guid(4) } : {}) },
      });
      assert.ok(String(url).endsWith("/refreshes/" + guid(4)));
      return json({ status: "Completed" });
    });
    const result = await api.send("power-bi/184", args);
    assert.equal(result.outcome, "completed", JSON.stringify(result));
    assert.deepEqual(calls, ["POST", "GET"]);
  }
});

test("a definitive refusal permits a fresh authorized request immediately", async (t) => {
  let writes = 0;
  const api = await tools(t, (url) => ++writes === 1 ? json({ errorCode: "InvalidRequest", message: "Job not accepted" }, 400)
    : json(undefined, 202, { location: String(url) + "/" + guid(4) }));
  const rejected = await api.send(job, input);
  assert.equal(rejected.http_status, 400);
  assert.equal(rejected.retry_confirmation, undefined);
  assert.equal(writes, 1);
  assert.equal((await api.send(job, input, { wait_for_completion: false })).http_status, 202);
  assert.equal(writes, 2);
});

for (const initiallyVisible of [true, false]) {
  test("correlated refresh evidence verifies the original without another write, initially visible=" + initiallyVisible, async (t) => {
    let visible = initiallyVisible, writes = 0, reads = 0;
    const refresh = "power-bi/184", args = { "path:groupId": guid(1), "path:datasetId": guid(2) };
    const api = await tools(t, (url, init) => {
      if (init.method === "POST") { writes++; return json({ error: { code: "Unavailable" } }, 503, { requestid: guid(4) }); }
      assert.equal(init.method, "GET");
      assert.equal(new URL(url).pathname, "/v1.0/myorg/groups/" + guid(1) + "/datasets/" + guid(2) + "/refreshes/" + guid(4));
      reads++;
      return visible ? json({ status: "Completed" }) : json({ error: { code: "NotFound" } }, 404);
    });
    const first = await api.send(refresh, args);
    if (initiallyVisible) {
      assert.equal(first.earlier_write_verified, true, JSON.stringify(first));
      assert.equal(first.outcome, "completed");
    } else {
      assert.equal(first.http_status, 503);
      assert.ok(first.retry_confirmation);
      assert.equal((await api.send(refresh, args)).error.code, "write_outcome_uncertain");
      visible = true;
      const recovered = await api.send(refresh, args);
      assert.equal(recovered.earlier_write_verified, true, JSON.stringify(recovered));
      assert.equal(recovered.outcome, "completed");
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
      if (init.method === "POST") return json({ error: { code: "Unavailable" } }, 503, { requestid: guid(4) });
      if (calls.length > 2) return json({ status: "Completed" });
      return json(status === 202 ? { status: "InProgress" } : { error: { code: "Throttled" } }, status, { "retry-after": "1" });
    });
    const answer = await api.send("power-bi/184", args);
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
    if (init.method === "POST") { writes++; return json({}, 503, { requestid: guid(4) }); }
    return visible ? json({ status: "Completed" }) : json({}, 404);
  });
  const first = await api.send("power-bi/184", args);
  assert.ok(first.retry_confirmation);
  visible = true;
  const observed = await api.send("power-bi/184", args, { retry_confirmation: first.retry_confirmation });
  assert.equal(observed.outcome, "completed");
  assert.equal(observed.earlier_write_verified, true);
  assert.equal(writes, 1);
});

test("a personal refresh recovers through its own details read and a cancelled refresh stays failed", async t => {
  const calls = [];
  const api = await tools(t, (url, init) => {
    calls.push([init.method, new URL(url).pathname]);
    return init.method === "POST"
      ? json({}, 503, { requestid: guid(4) })
      : json({ status: "Cancelled" });
  });
  const result = await api.send("power-bi/111", { "path:datasetId": guid(2) });
  assert.equal(result.earlier_write_verified, true, JSON.stringify(result));
  assert.equal(result.outcome, "failed");
  const path = "/v1.0/myorg/datasets/" + guid(2) + "/refreshes";
  assert.deepEqual(calls, [["POST", path], ["GET", path + "/" + guid(4)]]);
});

test("missing or malformed refresh IDs and inconclusive details cannot authorize a repeat", async t => {
  for (const [header, details, expected] of [
    [undefined, {}, ["POST"]],
    ["not-a-uuid", {}, ["POST"]],
    [guid(4), {}, ["POST", "GET", "GET"]],
    [guid(4), { status: "Unknown" }, ["POST", "GET", "GET"]],
  ]) {
    const calls = [];
    const api = await tools(t, (_url, init) => {
      calls.push(init.method);
      if (init.method === "POST") return json({}, 503, header ? { requestid: header } : {});
      return json(details);
    });
    const args = { "path:datasetId": guid(2) };
    const first = await api.send("power-bi/111", args);
    assert.ok(first.retry_confirmation);
    assert.equal(first.earlier_write_verified, undefined);
    const second = await api.send("power-bi/111", args);
    assert.equal(second.error.code, "write_outcome_uncertain");
    assert.equal(second.retry_confirmation, first.retry_confirmation);
    assert.deepEqual(calls, expected);
  }
});
