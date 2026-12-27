import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import * as fixtures from "./fixtures/chains.mjs";

test("chain fixture exports and catalog documents stay stable", () => {
  assert.deepEqual(Object.keys(fixtures), ["completed", "connectionHandlers", "connections", "context", "datasets", "datasources", "documentOf", "enums", "fakeInvoker", "folders", "gateways", "groups", "items", "kinDocument", "kinForward", "kinOperations", "listHandlers", "namedConnections", "noKin", "operationIds", "otherContext", "planningCorpus", "refreshHandlers", "refreshes", "reports", "roleAssignments", "roleHandlers", "rulesDocument", "shape", "sources", "stages", "workspaces"]);
  const corpus = fixtures.planningCorpus();
  const loaded = fixtures.operationIds.map((id) => corpus.valueSource(id));
  assert.equal(createHash("sha256").update(JSON.stringify(loaded)).digest("hex"), "4d2b55dbad084bdf98253517941e4dd49bac61f528f66cc136e9a24f3d84b087");
  assert.equal(fixtures.documentOf("fabric/2").members[0].source, fixtures.sources.workspaces);
  assert.equal(corpus.valueSource("fabric/2").document.members[0].source, fixtures.sources.workspaces);
  assert.equal(corpus.kin, fixtures.noKin);
  assert.equal(fixtures.kinDocument()["fabric/70"].lists[0].in_kind[0].members, fixtures.kinForward.members);
});

test("handler families preserve shared records and final overrides", () => {
  assert.equal(fixtures.listHandlers()["fabric/1"]().body.value, fixtures.workspaces);
  assert.equal(fixtures.connectionHandlers()["fabric/70"]().body.value, fixtures.connections);
  assert.equal(fixtures.refreshHandlers()["power-bi/160"]().body.value, fixtures.datasets);
  assert.equal(fixtures.roleHandlers()["fabric/75"]({ "path:workspaceId": "ws-abc" }).body.value, fixtures.roleAssignments["ws-abc"]);
  assert.deepEqual(fixtures.listHandlers()["fabric/2"]({ "query:type": "Report" }).body.value, fixtures.items.filter((item) => item.type === "Report"));
  assert.deepEqual(fixtures.connectionHandlers()["power-bi/71"]({ "path:gatewayId": "missing" }), { status: "failed", sent: true, http_status: 401, error: { error_code: "PowerBINotAuthorizedException" } });
  for (const [family, id] of [[fixtures.listHandlers, "fabric/1"], [fixtures.connectionHandlers, "fabric/70"], [fixtures.refreshHandlers, "power-bi/160"], [fixtures.roleHandlers, "fabric/75"]]) {
    const override = () => fixtures.completed("override");
    const handlers = family({ [id]: override });
    assert.equal(handlers[id], override);
    assert.equal(handlers[id]().body, "override");
  }
  const override = () => fixtures.completed("base override");
  assert.equal(fixtures.roleHandlers({ "fabric/1": override })["fabric/1"], override);
  assert.equal(fixtures.refreshHandlers({ "fabric/1": override })["fabric/1"], override);
  assert.deepEqual(fixtures.completed(null, { sent: false, complete: false }), { status: "completed", sent: false, http_status: 200, body: null, complete: false });
});

test("fake invoker preserves composition, call records and lifecycle", async () => {
  const values = { "body:displayName": "New" };
  const calls = [];
  const resumed = { status: "completed" };
  const invoker = fixtures.fakeInvoker({
    "fabric/20": (body, count, entry) => {
      calls.push({ body, count, entry });
      return { status: "uncertain" };
    },
    resume: (next) => { assert.equal(next.composed.id, "20"); return resumed; },
  });
  const target = { plane: "fabric", id: "20", values };
  const { composed } = await invoker.compose(target);
  assert.deepEqual(composed, { plane: "fabric", id: "20", effect: "write", display: { method: "POST", url: "https://fixture.test/fabric/20", body: values }, sha256: createHash("sha256").update(JSON.stringify(["fabric/20", values])).digest("hex") });
  assert.equal(composed.display.body, values);
  assert.deepEqual(invoker.composed, [{ id: "fabric/20", values }]);
  assert.equal(invoker.uncertain(composed), false);
  await invoker.send(composed, fixtures.context);
  await invoker.send(composed, fixtures.otherContext);
  assert.equal(invoker.uncertain(composed), true);
  assert.equal(invoker.uncertain({ ...composed, effect: "read" }), false);
  assert.deepEqual(calls.map((call) => call.count), [1, 2]);
  assert.equal(calls[0].body, values);
  assert.equal(calls[0].entry, composed);
  assert.equal(await invoker.resume({ composed }), resumed);
  invoker.release(composed);
  assert.deepEqual(invoker.sent, [{ id: "fabric/20", values, account: "tester" }, { id: "fabric/20", values, account: "someone-else" }, { id: "fabric/20", resumed: true }]);
  assert.deepEqual(invoker.released, ["fabric/20"]);
  const refused = fixtures.fakeInvoker({ refuseCompose: () => true });
  assert.deepEqual(await refused.compose(target), { error: { code: "invalid_input" } });
  assert.deepEqual(refused.composed, []);
  const error = { code: "custom" };
  assert.equal((await fixtures.fakeInvoker({ refuseCompose: () => error }).compose(target)).error, error);
  await assert.rejects(fixtures.fakeInvoker({}).send(composed, fixtures.context), { message: "no handler for fabric/20" });
});

test("rules fixtures preserve vocabulary, fields and array identity per fresh document", () => {
  const first = fixtures.rulesDocument();
  const second = fixtures.rulesDocument();
  const lists = ["choices", "reading_a_list", "context", "scope", "matching", "sets", "hand_over", "content", "same_record", "person"];
  assert.deepEqual(first, {
    document: fixtures.shape.documents.rules,
    kinds: Object.fromEntries(fixtures.shape.vocabularies.kind.map((kind) => [kind, "meaning"])),
    meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
    ...Object.fromEntries(lists.map((key) => [key, ["rule"]])),
    basis: "basis",
  });
  assert.deepEqual(second, first);
  assert.notEqual(first, second);
  assert.notEqual(first.kinds, second.kinds);
  assert.notEqual(first.choices, second.choices);
  for (const key of lists) {
    assert.equal(first[key], first.choices);
    assert.equal(second[key], second.choices);
  }
  first.choices.push("changed");
  first.kinds.extra = "changed";
  assert.deepEqual(second.choices, ["rule"]);
  assert.equal(second.kinds.extra, undefined);
});
