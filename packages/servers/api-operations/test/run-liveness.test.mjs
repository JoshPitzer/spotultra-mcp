import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { executorSettings } from "@spotultra/server-core";
import { createApiOperationsServer } from "../dist/src/index.js";
import { createRunDisk } from "../dist/src/runs/index.js";
import { corpusRuntime, json } from "./support/corpus.mjs";
import { guid } from "./support/generate.mjs";

test("forty notebook runs finish under their original IDs when pending Fabric operations succeed", { timeout: 30000 }, async (t) => {
  t.mock.property(executorSettings.lifecycle, "default_delay_ms", 0);
  const root = await mkdtemp(join(tmpdir(), "run-liveness-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = guid(1);
  const notebooks = ["Large notebook", "Nested notebook", "Reply notebook"].map((displayName, index) => ({
    id: guid(index + 2), displayName, type: "Notebook", description: "", workspaceId: workspace,
  }));
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const operations = new Map();
  let waiting = 0;
  const definition = { parts: [{ path: "notebook-content.ipynb", payload: "e30=", payloadType: "InlineBase64" }] };
  const api = await corpusRuntime(t, async (address, init) => {
    const path = new URL(address).pathname;
    if (path === "/v1/workspaces") return json({ value: [{ id: workspace, displayName: "Workspace", description: "" }] });
    if (path === `/v1/workspaces/${workspace}/notebooks`) return json({ value: notebooks });
    if (path.endsWith("/getDefinition")) {
      assert.equal(init.method, "POST");
      const id = guid(operations.size + 100);
      operations.set(id, { notebook: path.split("/").at(-2), checks: 0, results: 0 });
      return json(undefined, 202, { "x-ms-operation-id": id });
    }
    assert.equal(init.method, "GET");
    const operation = operations.get(path.split("/")[3]);
    assert.ok(operation, path);
    if (path.endsWith("/result")) {
      operation.results++;
      return json({ definition });
    }
    operation.checks++;
    if (operation.checks === 1) return json({ status: "Running" });
    if (operation.notebook === notebooks[0].id) {
      waiting++;
      await release.promise;
    }
    return json({ status: "Succeeded" });
  }, { runs_root: root });
  const server = createApiOperationsServer(api);
  const client = new Client({ name: "run-liveness", version: "0.0.0" });
  t.after(() => Promise.allSettled([client.close(), server.close()]));
  const [request, reply] = InMemoryTransport.createLinkedPair();
  await server.connect(reply);
  await client.connect(request);
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0]?.text);
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  const said = `Read ipynb definitions of ${notebooks.map((notebook) => notebook.displayName).join(", ")} in workspace ${workspace}`;
  const goal = { operations: ["fabric/513"], need: { said } };
  const answers = {
    "g1/path_parameters:workspaceId": { from: "person", said, id: workspace },
    "g1/path_parameters:notebookId": { from: "person", said, set: { where: { displayName: { any_of: notebooks.map((notebook) => notebook.displayName) } } } },
    "g1/query_parameters:format": { from: "client", value: "ipynb" },
  };
  const plan = await call("operation_plan", { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify(plan));
  const starts = [];
  for (let index = 0; index < 40; index++) {
    const started = await call("operation_run", { goal, answers, plan_sha256: plan.plan_sha256, start_token: "notebook-run-" + index });
    assert.equal(started.status, "running");
    starts.push(started.run_id);
  }
  assert.equal(new Set(starts).size, 40);
  while (waiting < starts.length) {
    t.signal.throwIfAborted();
    await setImmediate();
  }
  const statuses = await Promise.all(starts.map((run_id) => call("operation_run", { run_id, status: true })));
  assert.ok(statuses.every((status) => status.status === "running"));
  assert.ok(statuses.every((status) => status.counts.records.in_progress === 1 && status.counts.records.not_started === 2));
  release.resolve();
  await api.runner.idle();
  const finished = await Promise.all(starts.map((run_id) => call("operation_run", { run_id, status: true })));
  assert.deepEqual(finished.map((run) => run.run_id), starts);
  assert.ok(finished.every((run) => run.status === "completed" && run.counts.records.completed === 3), JSON.stringify(finished));
  assert.equal(operations.size, 120);
  assert.ok([...operations.values()].every((operation) => operation.checks === 2 && operation.results === 1));
  assert.deepEqual((await createRunDisk(root).records()).map((record) => record.run_id).sort(), [...starts].sort());
});
