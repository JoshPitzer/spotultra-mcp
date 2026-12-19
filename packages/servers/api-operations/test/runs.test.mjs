import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { completed, items, listHandlers } from "./fixtures/chains.mjs";
import { setup, goal } from "./support/run-scenarios.mjs";
import { readAs } from "./support/runs.mjs";

const runLimits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));

const abc = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };

test("a read-only chain looks up the named workspace, reads the goal list to its end and completes", async () => {
  const { invoker, start, call } = setup(listHandlers());
  const result = await start(goal(["fabric/2"]), abc);
  assert.equal(result.status, "completed");
  assert.deepEqual(invoker.sent.map((entry) => entry.id), ["fabric/1", "fabric/2"]);
  assert.equal(invoker.sent[1].values["path:workspaceId"], "ws-abc");
  assert.equal(result.result.total, items.length);
  assert.equal(result.result.list_complete, undefined);
  assert.equal(result.steps, undefined);
  const lookup = await call({ run_id: result.run_id, read: { step: "g1/path_parameters:workspaceId" } });
  assert.deepEqual(lookup.records.map((record) => record.displayName), ["ABC"]);
  const held = await call({ run_id: result.run_id, read: { step: "g1", offset: 1, limit: 2 } });
  assert.equal(held.total, items.length);
  assert.deepEqual(held.records.map((record) => record.id), ["it-2", "it-3"]);
});

test("a read goal with more than one list is read as one call, not as a guessed list", async () => {
  const { start } = setup({ "fabric/51": () => completed({ value: [], other: [] }, { result: { response: { value: [] } } }) });
  const result = await start(goal(["fabric/51"]), {});
  assert.equal(result.status, "completed");
  assert.deepEqual(result.result, { response: { value: [] } });
});

test("a run's response does not echo the answers given, read-only runs included, and says how it read a stated condition", async () => {
  const { start } = setup(listHandlers());
  const result = await start(goal(["fabric/2"]), abc);
  assert.equal(result.stated, undefined);
  assert.equal(JSON.stringify(result).includes("response:value[].displayName"), false);
  const filtered = await start(goal(["fabric/2"]), { ...abc, "g1/list": { set: { where: { displayName: { contains: "Sales" } } } } });
  assert.equal(filtered.stated, undefined);
  assert.deepEqual(Object.keys(filtered.conditions_read_as), ["g1/list"]);
  assert.match(readAs(filtered)[0], /Sales/u);
});

test("a read goal whose list read fails records its outcome and stops with the read's reason", async () => {
  const refusedRead = { status: "failed", sent: true, http_status: 200, error: { code: "api_response_invalid", reason: "The service returned an empty body where a page of records was expected." } };
  const { start, call } = setup(listHandlers({ "fabric/2": () => refusedRead }));
  const stopped = await start(goal(["fabric/2"]), abc);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.error.code, "failed");
  assert.match(stopped.error.message, /empty body/u);
  const items = await call({ run_id: stopped.run_id, read: { items: true } });
  assert.deepEqual(items.items.map((item) => item.outcomes.g1), ["failed"]);
  assert.equal(items.items[0].errors[0].http_status, 200);
});

test("an unreadable page is read again up to the configured bound, and only then stops the run", async () => {
  const unreadablePage = { status: "failed", sent: true, http_status: 200, error: { code: "api_response_invalid", body_unreadable: true, reason: "empty" } };
  const bound = runLimits.unreadable_read_retries;
  let calls = 0;
  const recovering = setup(listHandlers({ "fabric/2": () => (calls += 1) <= bound ? unreadablePage : completed({ value: items }) }));
  const recovered = await recovering.start(goal(["fabric/2"]), abc);
  assert.equal(recovered.status, "completed");
  assert.equal(recovering.invoker.sent.filter((entry) => entry.id === "fabric/2").length, bound + 1);
  const failing = setup(listHandlers({ "fabric/2": () => unreadablePage }));
  const stopped = await failing.start(goal(["fabric/2"]), abc);
  assert.equal(stopped.status, "stopped");
  assert.equal(failing.invoker.sent.filter((entry) => entry.id === "fabric/2").length, bound + 1);
});

test("a run returns only the selected fields of a read goal's records", async () => {
  const { start, call } = setup(listHandlers());
  const select = ["response:value[].id", "response:value[].displayName"];
  const result = await start(goal(["fabric/2"]), abc, { select });
  assert.equal(result.status, "completed");
  assert.deepEqual(result.result.records, items.map((item) => ({ id: item.id, displayName: item.displayName })));
  const held = await call({ run_id: result.run_id, read: { step: "g1", limit: 2 } });
  assert.deepEqual(held.records, items.slice(0, 2).map((item) => ({ id: item.id, displayName: item.displayName })));
  const all = await start(goal(["fabric/2"]), abc);
  assert.deepEqual(all.result.records, items);
});

test("the sentence about a failed read carries the first line of the service's message up to the limit, and the reply carries no facts beside the error", async () => {
  const long = `The item could not be read.\n   at Microsoft.Stack.Frame()\n${"   at Another.Frame()\n".repeat(40)}`;
  const { start } = setup({ "fabric/1": () => ({ status: "failed", sent: true, http_status: 500, error: { code: "api_error_response", http_status: 500, error_code: "InternalError", error_message: long } }) });
  const stopped = await start(goal(["fabric/2"]), abc);
  assert.equal(stopped.error.message, "Reading fabric/1 failed: HTTP 500, code InternalError: The item could not be read.");
  assert.deepEqual(Object.keys(stopped.error), ["code", "message"]);
  assert.equal(stopped.stop, undefined);
  const wordy = setup({ "fabric/1": () => ({ status: "failed", sent: true, http_status: 500, error: { code: "api_error_response", http_status: 500, error_code: "InternalError", error_message: "x".repeat(900) } }) });
  const cut = await wordy.start(goal(["fabric/2"]), abc);
  assert.ok(cut.error.message.length < runLimits.max_message_length + 80 && cut.error.message.endsWith(" …."), cut.error.message.slice(-20));
});
