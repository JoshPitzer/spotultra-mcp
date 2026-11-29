import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createApiOperationsServer } from "../dist/src/index.js";
import { createRunDisk } from "../dist/src/runs/index.js";
import { corpusRuntime, json } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";

test("a saved Power BI review survives 32 later Fabric inventories and rechecks targets before a write", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "capacity-review-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let targets = [guid(2), guid(3)];
  let reportReads = 0;
  const deletes = [];
  const api = await corpusRuntime(t, (address, init) => {
    const path = new URL(address).pathname;
    if (init.method === "DELETE") {
      deletes.push(path.split("/").at(-1));
      return new Response(null, { status: 200 });
    }
    assert.equal(init.method, "GET");
    if (path.endsWith("/groups")) return json({ value: [{ id: guid(1), name: "ABC" }] });
    if (path.endsWith("/reports")) {
      reportReads++;
      return json({ value: targets.map((id) => ({ id, name: "Report " + id })) });
    }
    assert.equal(path, "/v1/workspaces");
    return json({ value: [{ id: guid(1), displayName: "ABC", description: "" }] });
  }, { runs_root: root });
  const server = createApiOperationsServer(api);
  const client = new Client({ name: "capacity-review", version: "0.0.0" });
  t.after(() => Promise.allSettled([client.close(), server.close()]));
  const [request, reply] = InMemoryTransport.createLinkedPair();
  await server.connect(reply);
  await client.connect(request);
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  const draft = async (goal, answers) => {
    const plan = await call("operation_plan", { goal, answers });
    assert.equal(plan.runnable, true);
    return { goal, answers, plan_sha256: plan.plan_sha256 };
  };
  const deletion = await draft({ operations: ["power-bi/200"], need: { said: "Delete every report in workspace ABC" } }, {
    "g1/path_parameters:groupId": { from: "person", said: "workspace ABC", match: { name: "ABC" } },
    "g1/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
  });
  const start = { ...deletion, start_token: "pending-review" };
  const { run_id } = await call("operation_run", start);
  await api.runner.idle();
  const status = () => call("operation_run", { run_id, status: true });
  const original = await status();
  assert.equal(original.status, "needs_confirmation");
  const inventory = await draft({ operations: ["fabric/106"], need: { said: "List my workspaces" } }, {});
  for (let i = 0; i < 32; i++) {
    const completed = await call("operation_run", { ...inventory, start_token: "list-" + i });
    assert.equal(completed.status, "completed");
  }
  assert.equal((await createRunDisk(root).records()).length, 33);
  targets = [guid(3), guid(4)];
  const oldReads = reportReads;
  const duplicate = await call("operation_run", start);
  assert.equal(duplicate.run_id, run_id);
  await status();
  await api.runner.idle();
  const restored = await status();
  assert.equal(restored.status, "needs_confirmation");
  assert.equal(restored.run_id, run_id);
  assert.equal(reportReads, oldReads + 1);
  assert.deepEqual(restored.confirmation.writes.flatMap((write) => write.shown.map((item) => item.id)), targets);
  assert.notEqual(restored.confirmation.digest, original.confirmation.digest);
  for (const confirm of [original.confirmation.digest, original.confirmation.skip_failures.digest]) {
    const refused = await call("operation_run", { run_id, confirm });
    assert.equal(refused.code ?? refused.error?.code, "confirmation_mismatch");
  }
  assert.deepEqual(deletes, []);
  await call("operation_run", { run_id, confirm: restored.confirmation.digest });
  await api.runner.idle();
  assert.equal((await status()).status, "completed");
  assert.deepEqual(deletes, targets);
});
