import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { RunLifecycle } from "../dist/src/runs/lifecycle.js";
import { digestIndex, recordDigest } from "../dist/src/runs/identity-index.js";
import { heldIdentity, progressPlace, relocatedItem, sourceRef } from "../dist/src/runs/run-facts.js";
import { RunCatalog } from "../dist/src/runs/execution-catalog.js";
import { RunStateOwner } from "../dist/src/runs/state.js";
import { RunReview } from "../dist/src/runs/review.js";
import { createRunFactory } from "../dist/src/runs/run-creation.js";
import { runsConfig } from "../dist/src/runs/config.js";

function fresh() {
  return createRunFactory({ store: { origins: new WeakMap() } }).fresh("run", "owner", undefined, { request: {}, plan: { inputs: [], steps: [] } }, {});
}

test("component capabilities reject mutation outside their state area, including nested stage and item state", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "run-state-types-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stateModule = fileURLToPath(new URL("../dist/src/runs/state.js", import.meta.url));
  const catalogModule = fileURLToPath(new URL("../dist/src/runs/execution-catalog.js", import.meta.url));
  const typesModule = fileURLToPath(new URL("../dist/src/runs/types.js", import.meta.url));
  const valid = [
    `import type { RunStateOwner } from ${JSON.stringify(stateModule)};`,
    `import type { RecordRun } from ${JSON.stringify(typesModule)};`,
    `import { RunCatalog } from ${JSON.stringify(catalogModule)};`,
    "declare const deps: ConstructorParameters<typeof RunCatalog>[0];",
    "declare const owner: RunStateOwner;",
    "new RunCatalog(deps, { plan: owner.catalog().plan });",
    "declare const record: RecordRun;",
    "const view = owner.batches();",
    "const selected = owner.selecting();",
    "const dispatch = owner.dispatch();",
    "const stage = owner.progress.record(() => record);",
    "stage.cursor += 1;",
    "owner.progress.item(view.items![0]!).steps.clear();",
    "owner.selection.item(view.items![0]!)!.selections?.clear();",
    "owner.selecting().selections.clear();",
  ];
  const forbidden = [
    'view.status = "paused";',
    "view.items?.push(view.items[0]!);",
    "view.items?.[0]?.steps.clear();",
    'view.items![0]!.steps.get("g1")!.outcome = "completed";',
    "dispatch.recordRun?.approved.clear();",
    "dispatch.recordRun?.targetItems.get(0)?.steps.clear();",
    "dispatch.fileRun?.inventory?.found.clear();",
    'selected.selections.get("s1")!.read.in_kind![0]!.reads = 0;',
    "owner.inputs().tokens.clear();",
    "owner.lists().confirmed.clear();",
    "owner.dispatch().selections.clear();",
    "owner.tokens.view.tokens.clear();",
    "owner.progress.items()?.[0]?.selections?.clear();",
    "owner.selection.item(view.items?.[0])?.steps.clear();",
    "stage.approved.clear();",
    "stage.reviewed.push(record.reviewed[0]!);",
    "owner.tokens.view.items;",
    "owner.catalog().items;",
    "owner.catalog().tokens;",
    "owner.transport().plan;",
    "owner.items().confirmation;",
    "owner.recovery().notes;",
    "owner.execution().status;",
    "owner.selecting().confirmation;",
    "owner.review().tokens;",
    "owner.batches().tokens;",
  ];
  const source = join(root, "ownership.mts");
  await writeFile(source, [...valid, ...forbidden].join("\n"));
  const compiler = fileURLToPath(new URL("../../../../node_modules/typescript/bin/tsc", import.meta.url));
  const result = spawnSync(process.execPath, [compiler, "--ignoreConfig", "--noEmit", "--strict", "--exactOptionalPropertyTypes", "--skipLibCheck", "--module", "NodeNext", "--target", "ES2024", source], { encoding: "utf8", timeout: 30000 });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  const diagnostics = [...result.stdout.matchAll(/ownership\.mts\((\d+),\d+\): error TS\d+/gu)].map((match) => Number(match[1]));
  assert.deepEqual([...new Set(diagnostics)], forbidden.map((_, index) => valid.length + index + 1), result.stdout + result.stderr);
  assert.equal(diagnostics.length, forbidden.length, result.stdout + result.stderr);
});

test("state owners preserve item, record, map, stage and weak-map identity", () => {
  const run = fresh();
  const owner = new RunStateOwner(run);
  const lifecycle = new RunLifecycle(run);
  const record = {};
  const item = { index: 0, name: "target", record, steps: new Map() };
  const selection = { records: [record], identities: ["id"], names: ["target"], read: { records: [record], complete: true, first_page_only: false, pages: 1 } };
  owner.progress.setItems([item]);
  owner.selection.remember("s1", selection);
  run.origins.set(record, { key: "id" });
  const review = new RunReview(owner.review(), lifecycle, () => 0, () => []);
  const stage = owner.progress.record(() => review.recordStage([item]));
  const view = owner.dispatch();
  assert.equal(view.items, run.items);
  assert.equal(view.items[0], item);
  assert.equal(owner.progress.item(view.items[0]), item);
  assert.equal(owner.selection.item(view.items[0]), item);
  const selected = owner.selecting();
  assert.equal(selected.selections, run.selections);
  assert.equal(selected.selections.get("s1"), selection);
  assert.equal(selected.selections.get("s1").records[0], record);
  assert.equal(view.origins.get(record), run.origins.get(record));
  assert.equal(view.recordRun, stage);
  assert.equal(view.recordRun.targetItems.get(0), item);
  assert.equal(Reflect.set(view, "busy", true), false);
  assert.equal(Reflect.deleteProperty(view, "items"), false);
  const token = { kind: runsConfig.codes.token_kinds.record, operation: "operation", value: "id", name: "target", record };
  owner.tokens.keep("token", token);
  assert.equal(run.tokens.get("token"), token);
  assert.equal(owner.tokens.view.tokens.get("token").record, record);
});

test("selection ownership preserves lazy map identity and records a choice before computing its scope", () => {
  const run = fresh();
  const owner = new RunStateOwner(run);
  const item = { index: 0, name: "target", steps: new Map() };
  run.plan.steps.push({ key: "lookup", repeat: "scope" });
  owner.progress.setItems([item]);
  assert.equal(item.selections, undefined);
  assert.equal(owner.selection.selectedAt("lookup", item), undefined);
  assert.ok(item.selections instanceof Map);
  const selections = item.selections;
  const selection = { records: [], identities: [], names: [], read: { records: [], complete: true, first_page_only: false, pages: 0 } };
  owner.selection.accept("lookup", selection, { ref: "input", name: "chosen" }, () => {
    assert.equal(item.selections.get("lookup"), selection);
    assert.equal(run.chosen.at(-1).name, "chosen");
    assert.equal(run.picks.length, 0);
    return { ref: "input", token: "token", scope: "scope" };
  }, item);
  assert.equal(owner.selection.take("lookup", owner.selection.item(item)), selection);
  assert.equal(item.selections, selections);
  assert.equal(item.selections.size, 0);
  assert.equal(run.picks.length, 1);
});

test("lifecycle cancellation preserves release ordering and stop timestamps observe an idle run", () => {
  const run = fresh();
  const lifecycle = new RunLifecycle(run);
  const { codes, limits, texts } = runsConfig;
  const first = {};
  const second = {};
  const result = { outcome: codes.outcomes.awaiting_confirmation };
  run.items = [{ index: 0, name: "target", steps: new Map([["g1", result]]) }];
  run.confirmation = { writes: [{ composed: first }] };
  run.confirmed.set("write", { composed: second });
  run.nestedSelection = {};
  run.childMatches = new Map();
  run.recordConditions = new Map();
  run.offsetReads = new Map();
  run.in_flight = { item: run.items[0], step: "g1" };
  const released = [];
  lifecycle.cancel((composed) => {
    released.push(composed);
    assert.equal(result.outcome, codes.outcomes.awaiting_confirmation);
    assert.ok(run.in_flight);
    assert.equal(run.confirmation === undefined, composed === second);
  });
  assert.deepEqual(released, [first, second]);
  assert.equal(run.confirmed.size, 0);
  assert.equal(run.confirmation, undefined);
  assert.equal(result.outcome, codes.outcomes.not_sent);
  assert.equal(result.note, texts.not_sent_cancelled);
  assert.equal(run.items[0].steps.get("g1"), result);
  for (const key of ["nestedSelection", "childMatches", "recordConditions", "offsetReads", "in_flight"]) assert.equal(key in run, false);
  assert.equal(run.status, codes.statuses.stopped);
  assert.equal(run.stop.reason, limits.cancelled_reason);
  run.busy = true;
  lifecycle.stopped(() => { assert.equal(run.busy, false); return 123; });
  assert.equal(run.stopped_at, 123);
});

test("identity lookup caches across capabilities without writing to the aggregate or a frozen view", () => {
  const run = fresh();
  const owner = new RunStateOwner(run);
  const item = (index, value) => ({ index, name: "target", record: { value }, steps: new Map() });
  const first = item(0, "first");
  const second = item(1, "second");
  owner.progress.setItems([first, second]);
  const before = Reflect.ownKeys(run);
  const recovery = owner.recovery();
  const index = digestIndex(recovery);
  assert.equal(digestIndex(owner.dispatch()), index);
  assert.equal(digestIndex(run), index);
  assert.deepEqual(Reflect.ownKeys(run), before);
  const frozen = Object.freeze({ items: run.items, plan: run.plan });
  assert.deepEqual(heldIdentity(frozen, first), { record_digest: recordDigest(first.record) });
  assert.equal(digestIndex(frozen), digestIndex(frozen));
  run.items.push(item(2, "third"));
  const appended = digestIndex(recovery);
  assert.notEqual(appended, index);
  assert.equal(appended.count, 3);
  assert.equal(digestIndex(owner.batches()), appended);
  owner.progress.setItems([...run.items]);
  const replaced = digestIndex(recovery);
  assert.notEqual(replaced, appended);
  assert.equal(replaced.items, run.items);
  delete run.items;
  assert.equal(digestIndex(recovery), undefined);
});

test("identity indexes retain ancestor source grouping and unique held-record relocation", () => {
  const run = fresh();
  run.plan.sets = [{ ref: "original" }, { ref: "alias", source_ref: "original" }];
  const parent = (ref, value) => ({ ref, name: "parent", record: { value } });
  const firstParent = parent("original", "first");
  const secondParent = parent("alias", "second");
  const item = (index, outer, value) => ({ index, name: "target", outer, record: { value }, steps: new Map() });
  const first = item(0, firstParent, "first");
  const second = item(1, secondParent, "second");
  run.items = [first, second];
  const view = new RunStateOwner(run).recovery();
  assert.equal(sourceRef(view, "alias"), "original");
  assert.deepEqual(heldIdentity(view, firstParent), { record_digest: recordDigest(firstParent.record) });
  assert.deepEqual(heldIdentity(view, secondParent), { record_digest: recordDigest(secondParent.record) });
  assert.equal(heldIdentity(view, { ...firstParent, identity: "known" }), "known");
  assert.equal(heldIdentity(view, { name: "missing", record: {} }), null);
  const line = { ...progressPlace(view, second, "g1"), event: "settled" };
  assert.equal(relocatedItem(view, first, line), second);
  run.items.push(item(2, secondParent, "second"));
  assert.equal(relocatedItem(view, first, line), first);
});

test("service read boundaries stay live and hide unrelated state", () => {
  const run = fresh();
  const owner = new RunStateOwner(run);
  const catalog = owner.catalog();
  assert.deepEqual(Reflect.ownKeys(catalog), ["plan"]);
  assert.equal(catalog.plan, run.plan);
  assert.equal(catalog.tokens, undefined);
  assert.equal("tokens" in catalog, false);
  assert.equal(Object.getOwnPropertyDescriptor(catalog, "tokens"), undefined);
  run.plan = { ...run.plan, steps: [{ key: "later", operation: "later" }] };
  assert.equal(catalog.plan, run.plan);
  const recovery = owner.recovery();
  assert.equal(recovery.items, undefined);
  const item = { index: 0, name: "later", steps: new Map() };
  owner.progress.setItems([item]);
  assert.equal(recovery.items, run.items);
  assert.equal(recovery.items[0], item);
  assert.equal(Reflect.set(catalog, "plan", {}), false);
  assert.equal(Reflect.set(owner.transport(), "notes", run.notes), true);
  assert.equal(owner.transport().notes, run.notes);
});

test("catalog keeps form iteration across awaits and observes later plan replacements", async () => {
  const run = fresh();
  run.plan.steps.push({ key: "first", operation: "first" }, { key: "second", operation: "second" });
  const calls = [];
  const forms = new Map();
  const catalog = new RunCatalog({ corpus: {
    form: async (operation) => {
      calls.push(operation);
      if (operation === "first") {
        await Promise.resolve();
        run.plan = { ...run.plan, steps: [{ key: "later", operation: "later" }] };
      }
      const form = { operation };
      forms.set(operation, form);
      return form;
    },
    valueSource: (operation) => ({ status: "loaded", document: { members: [{ member: operation }] } }),
  } }, new RunStateOwner(run).catalog());
  await catalog.prepareForms();
  assert.deepEqual(calls, ["first", "second"]);
  assert.equal(catalog.preparedForm("first"), forms.get("first"));
  assert.equal(catalog.preparedForm("later"), undefined);
  await catalog.prepareForms();
  await catalog.prepareForms();
  assert.deepEqual(calls, ["first", "second", "later"]);
  assert.equal(await catalog.form("later"), forms.get("later"));
  assert.deepEqual(catalog.memberDocument({ step: "later", member: "later" }), { member: "later" });
});
