import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test, { mock } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import { temporary } from "./corpus-fixture.mjs";
import { CorpusRefusal, CorpusRetrievalFailure, GitFailure } from "../dist/data/corpus-errors.js";
import { corpusMaintenanceValues, formatCorpusFailure, formatCorpusOutcome, formatCorpusStatus } from "../dist/data/corpus-presentation.js";

const settings = JSON.parse(await fs.readFile(new URL("../config/runtime.json", import.meta.url), "utf8")).corpus;
const previous = "a".repeat(40), next = "b".repeat(40);
let cleanupFailure = false;
mock.module("node:fs/promises", { namedExports: {
  ...fs,
  rm: async (path, options) => {
    if (cleanupFailure && String(path).includes(settings.staging_prefix)) throw Object.assign(new Error("private filesystem detail"), { code: "EACCES", syscall: "rm" });
    return fs.rm(path, options);
  },
} });
const { createCorpusWorkflows } = await import("../dist/data/corpus-workflows.js");

async function maintained(t) {
  const root = await temporary(t, "corpus-boundary-");
  const configuration = { corpus_root: root, corpus_source: "installed", data_home: root, settings: { corpus: settings } };
  return { configuration, program: "spotultra-mcp", inspector: {}, base: corpusMaintenanceValues(configuration, "spotultra-mcp") };
}

function repository(events) {
  const record = (name, value) => async (...args) => { events.push([name, ...args]); return value; };
  return {
    managed: record("managed", { kind: "managed", state: { repository: "fixture", previous, changes: [] } }),
    fetch: record("fetch"), recordCheck: record("recordCheck"), storedRef: record("storedRef", "pinned"),
    resolveRef: record("resolveRef", { found: true, reference: { label: "pinned", commit: next } }),
    readerAt: (root, commit) => { events.push(["readerAt", root, commit]); return async () => commit; },
    changedPaths: record("changedPaths", ["fabric/1/operation-contract/operation-contract.json"]),
    checkout: record("checkout"), sparse: record("sparse"), storeRef: record("storeRef"),
  };
}

function inspector(events, valid = true) {
  return {
    content: async () => { events.push(["content"]); return ["index.json", "fabric"]; },
    inspect: async () => { events.push(["inspect"]); return { valid, problem: "incompatible" }; },
    revision: async (read) => { events.push(["revision", await read("index.json")]); return { operations: ["fabric/1"], retired: [] }; },
    change: () => ({ added: [], removed: [], changed: ["fabric/1"], retired: [] }),
  };
}

test("maintenance uses a repository interface and returns an outcome independently of CLI formatting", async (t) => {
  const input = await maintained(t), events = [];
  input.inspector = inspector(events);
  const outcome = await createCorpusWorkflows(repository(events)).update(input, input.base);
  assert.equal(outcome.result.kind, "updated");
  assert.equal(outcome.result.commit, next);
  assert.equal("message" in outcome.result, false);
  assert.deepEqual(events.map(([name]) => name), ["managed", "fetch", "recordCheck", "storedRef", "resolveRef", "readerAt", "revision", "readerAt", "revision", "changedPaths", "checkout", "content", "sparse", "inspect", "storeRef"]);
  assert.deepEqual(events.find(([name]) => name === "resolveRef"), ["resolveRef", input.configuration.corpus_root, "pinned"]);
  const reply = formatCorpusOutcome(settings, outcome, input.base, input.configuration);
  assert.deepEqual(Object.keys(reply), ["path", "state", "repository", "ref", "commit", "previous", "changes", "message"]);
  assert.equal(reply.message, `The corpus was updated from commit ${previous.slice(0, settings.commit_short_length)} to ${next.slice(0, settings.commit_short_length)}: 0 operations added, 0 removed, 1 changed and 0 retired by Microsoft (1 before, 1 after). Tell the user what changed. The MCP client must be restarted before the server uses the new corpus.`);
});

test("a rejected update restores checkout and sparse content before reporting the refusal", async (t) => {
  const input = await maintained(t), events = [];
  input.inspector = inspector(events, false);
  await assert.rejects(createCorpusWorkflows(repository(events)).update(input, input.base), (error) => {
    assert.ok(error instanceof CorpusRefusal);
    const reply = formatCorpusFailure(settings, error, input.base, input.configuration.corpus_root);
    assert.equal(reply.error.code, "corpus_update_invalid");
    assert.equal(reply.error.message, `The corpus at commit ${next.slice(0, settings.commit_short_length)} is not usable, so the update was undone and commit ${previous.slice(0, settings.commit_short_length)} is installed again: incompatible`);
    return true;
  });
  assert.deepEqual(events.filter(([name]) => ["checkout", "content", "sparse", "storeRef"].includes(name)), [
    ["checkout", input.configuration.corpus_root, next], ["content"], ["sparse", input.configuration.corpus_root, ["index.json", "fabric"]],
    ["checkout", input.configuration.corpus_root, previous], ["content"], ["sparse", input.configuration.corpus_root, ["index.json", "fabric"]],
  ]);
});

test("retrieval and cleanup failures retain both diagnostics through presentation", async (t) => {
  const root = await temporary(t, "corpus-retrieval-cleanup-");
  const failure = new GitFailure("fatal: fixture retrieval failed", false);
  const workflows = createCorpusWorkflows({ unsafe: () => false, clone: async () => { throw failure; } });
  const input = { data_root: root, directory: "_operations", repository: "fixture", settings, inspector: {} };
  const target = join(root, input.directory), base = { program: "spotultra-mcp", data_root_argument: root, path: target };
  cleanupFailure = true;
  try {
    await assert.rejects(workflows.setup(input, base), (error) => {
      assert.ok(error instanceof CorpusRetrievalFailure);
      const reply = formatCorpusFailure(settings, error, base, target);
      assert.equal(reply.error.code, "corpus_retrieve_failed");
      assert.equal(reply.error.git_output, failure.output);
      assert.equal(reply.error.reason, "other");
      assert.match(reply.error.message, /git reported: "fatal: fixture retrieval failed"/u);
      assert.equal(reply.error.cleanup_error.stage, "cleanup");
      assert.equal(reply.error.cleanup_error.filesystem_code, "EACCES");
      assert.equal(reply.error.cleanup_error.target_path, target);
      assert.equal(JSON.stringify(reply).includes("private filesystem detail"), false);
      return true;
    });
  } finally { cleanupFailure = false; }
});

test("status presentation handles unmanaged, unavailable and unreadable repositories without repository access", () => {
  const configuration = { corpus_root: "/corpus", corpus_source: "installed", settings: { corpus: settings } };
  const inspection = { valid: true, operations_usable: true, operations: 2, value_sources: {} };
  const snapshot = (kind) => ({ present: true, inspection, repository: { kind } });
  assert.equal(formatCorpusStatus(configuration, "spotultra-mcp", snapshot("unavailable")).state, "git_unavailable");
  const unreadable = formatCorpusStatus(configuration, "spotultra-mcp", snapshot("unreadable"));
  assert.equal(unreadable.state, "ready");
  assert.equal(unreadable.commit, null);
  assert.equal(unreadable.next_step, "The operations corpus is ready.");
  const unmanaged = formatCorpusStatus({ ...configuration, corpus_source: "option" }, "spotultra-mcp", snapshot("unmanaged"));
  assert.equal(unmanaged.state, "ready");
  assert.equal("commit" in unmanaged, false);
});

test("installation validates and records the selected revision before promotion and removes staging", async (t) => {
  const root = await temporary(t, "corpus-install-order-"), events = [];
  const access = {
    ...repository(events), unsafe: () => false,
    clone: async (repository, staging) => { events.push(["clone", repository, staging]); await fs.mkdir(staging); },
    hasRefs: async () => { events.push(["hasRefs"]); return true; },
  };
  const input = { data_root: root, directory: "_operations", repository: "fixture", ref: "requested", settings, inspector: { ...inspector(events), index_file: "index.json" } };
  const outcome = await createCorpusWorkflows(access).setup(input, {});
  const target = join(root, input.directory), staging = events[0][2];
  assert.deepEqual(outcome, { path: target, result: { kind: "installed", repository: "fixture", ref: "pinned", commit: next, operations: 1 } });
  assert.deepEqual(events.map(([name]) => name), ["clone", "hasRefs", "sparse", "resolveRef", "readerAt", "revision", "checkout", "content", "sparse", "inspect", "storeRef", "recordCheck"]);
  assert.deepEqual(events[2], ["sparse", staging, ["index.json"]]);
  assert.deepEqual(events[3], ["resolveRef", staging, "requested"]);
  assert.equal((await fs.stat(target)).isDirectory(), true);
  assert.deepEqual(await fs.readdir(root), [input.directory]);
});

test("inspection retains lazy repository access, source gating and commit failure handling", async (t) => {
  const root = await temporary(t, "corpus-inspection-"), events = [];
  const details = { kind: "unreadable" };
  const workflows = createCorpusWorkflows({
    installedDetails: async (path) => { events.push(["installedDetails", path]); return details; },
    commit: async (path) => { events.push(["commit", path]); throw new Error("unreadable"); },
  });
  assert.deepEqual(Object.keys(workflows), ["check", "update", "setup", "status", "commit", "available"]);
  assert.deepEqual(events, []);
  const inspection = { valid: true };
  const inspect = { inspect: async (path) => { events.push(["inspect", path]); return inspection; } };
  const managed = { corpus_root: root, corpus_source: "installed" };
  assert.deepEqual(await workflows.status({}, inspect), { present: false });
  assert.equal(await workflows.available({}), false);
  assert.equal(await workflows.commit({}), null);
  assert.deepEqual(events, []);
  assert.deepEqual(await workflows.status({ ...managed, corpus_source: "option" }, inspect), { present: true, inspection, repository: { kind: "unmanaged" } });
  assert.equal(await workflows.commit({ ...managed, corpus_source: "option" }), null);
  assert.equal(await workflows.available(managed), true);
  assert.deepEqual(events, [["inspect", root]]);
  events.length = 0;
  assert.deepEqual(await workflows.status(managed, inspect), { present: true, inspection, repository: details });
  assert.equal(await workflows.commit(managed), null);
  assert.deepEqual(events, [["inspect", root], ["installedDetails", root], ["commit", root]]);
});

test("directory presence follows symlinks, rejects files and treats stat failures as absent", async (t) => {
  const root = await temporary(t, "corpus-directory-");
  const file = join(root, "file"), link = join(root, "link"), missing = join(root, "missing");
  await fs.writeFile(file, "content");
  await fs.symlink(root, link, "dir");
  const { isDirectory } = await import("../dist/data/directory.js");
  const { present } = await import("../dist/data/corpus-workflow-access.js");
  assert.equal(present, isDirectory);
  const workflows = createCorpusWorkflows({});
  for (const [path, expected] of [[root, true], [link, true], [file, false], [missing, false], [join(file, "child"), false]]) {
    assert.equal(await present(path), expected);
    assert.equal(await workflows.available({ corpus_root: path }), expected);
  }
});

test("corpus dependencies remain acyclic including type imports, with concrete adapters composed only by the facade", async () => {
  const root = fileURLToPath(new URL("../src/data/", import.meta.url));
  const files = (await fs.readdir(root)).filter((file) => /^corpus(?:-.*)?\.ts$/u.test(file));
  const graph = new Map();
  for (const file of files) {
    const ast = parse(await fs.readFile(join(root, file), "utf8"), { sourceType: "module", plugins: ["typescript"] });
    const imports = ast.program.body.filter((node) => ["ImportDeclaration", "ExportNamedDeclaration"].includes(node.type) && node.source).map((node) => node.source.value);
    graph.set(join(root, file), imports.filter((specifier) => specifier.startsWith(".")).map((specifier) => resolve(dirname(join(root, file)), specifier.replace(/\.js$/u, ".ts"))));
    if (["corpus-workflows.ts", "corpus-installation.ts", "corpus-maintenance.ts", "corpus-inspection.ts", "corpus-workflow-access.ts"].includes(file)) {
      assert.equal(imports.some((specifier) => /corpus-(?:git|presentation)\.js$/u.test(specifier) || specifier === "node:child_process" || specifier.includes("/instructions/")), false);
    }
    if (file !== "corpus-workflows.ts") assert.equal(imports.some((specifier) => /corpus-(?:installation|maintenance|inspection)\.js$/u.test(specifier)), false);
    if (file === "corpus-git.ts" || file === "corpus-presentation.ts") assert.equal(imports.some((specifier) => /corpus(?:-workflows)?\.js$/u.test(specifier)), false);
  }
  const visited = new Set(), active = new Set();
  function visit(file) {
    assert.equal(active.has(file), false, `dependency cycle at ${file}`);
    if (visited.has(file)) return;
    active.add(file);
    for (const target of graph.get(file) ?? []) visit(target);
    active.delete(file); visited.add(file);
  }
  for (const file of graph.keys()) visit(file);
});

test("status freshness and next step are reevaluated whenever the same saved snapshot is rendered", async (t) => {
  const root = await temporary(t, "corpus-freshness-");
  const now = Date.parse("2026-01-01T00:00:00Z");
  const interval = settings.check_interval_ms;
  const configuration = { corpus_root: root, corpus_source: "installed", settings: { corpus: { ...settings } } };
  const inspection = { valid: true, operations_usable: true, operations: 2, value_sources: {} };
  const repository = { kind: "available", details: { commit: previous, date: "", ref: "main", origin: "fixture", changes: "", checked: new Date(now).toISOString(), available: previous } };
  const workflows = createCorpusWorkflows({ installedDetails: async () => repository });
  t.mock.method(Date, "now", () => now);
  const snapshot = await workflows.status(configuration, { inspect: async () => inspection });
  const first = formatCorpusStatus(configuration, "spotultra-mcp", snapshot);
  assert.equal(first.update.check_due, false);
  Date.now.mock.mockImplementation(() => now + interval);
  const second = formatCorpusStatus(configuration, "spotultra-mcp", snapshot);
  assert.equal(second.update.check_due, true);
  assert.notEqual(second.next_step, first.next_step);
  assert.deepEqual(snapshot, { present: true, inspection, repository });
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot);
  configuration.settings.corpus.check_interval_ms = interval + 1;
  const third = formatCorpusStatus(configuration, "spotultra-mcp", snapshot);
  assert.equal(third.update.check_due, false);
  assert.equal(third.next_step, first.next_step);
});

test("plain status snapshots preserve timestamp boundaries and render-time configuration", (t) => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  const configuration = { corpus_root: "/corpus", corpus_source: "installed", settings: { corpus: settings } };
  t.mock.method(Date, "now", () => now);
  for (const [checked, due] of [
    ["", true], [undefined, true], ["invalid", true],
    [new Date(now - settings.check_interval_ms).toISOString(), true],
    [new Date(now - settings.check_interval_ms + 1).toISOString(), false],
    [new Date(now + 1).toISOString(), false],
  ]) {
    const snapshot = { present: true, inspection: { valid: true, operations_usable: true, operations: 2, value_sources: {} }, repository: { kind: "available", details: { commit: previous, date: "", ref: "main", origin: "fixture", changes: "", checked, available: previous } } };
    const reply = formatCorpusStatus(configuration, "spotultra-mcp", snapshot);
    assert.equal(reply.update.check_due, due);
    const values = { program: "spotultra-mcp", path: "/corpus", commit: previous.slice(0, settings.commit_short_length), available: previous.slice(0, settings.commit_short_length), last_checked: checked || settings.messages.never_checked };
    const expected = settings.messages.status[due ? "check_due" : "current"].replace(/\{(\w+)\}/gu, (_, key) => values[key]);
    assert.equal(reply.next_step, expected);
  }
});

test("status collection and branches without a timestamp do not access the clock", async (t) => {
  const root = await temporary(t, "corpus-no-clock-");
  const configuration = { corpus_root: root, corpus_source: "installed", settings: { corpus: settings } };
  const inspection = { valid: true, operations_usable: true, operations: 2, value_sources: {} };
  const repository = { kind: "available", details: { commit: previous, date: "", ref: "main", origin: "fixture", changes: "", checked: "2026-01-01T00:00:00Z", available: previous } };
  t.mock.method(Date, "now", () => { throw new Error("unexpected clock access"); });
  const workflows = createCorpusWorkflows({ installedDetails: async () => repository });
  assert.deepEqual(await workflows.status(configuration, { inspect: async () => inspection }), { present: true, inspection, repository });
  formatCorpusStatus(configuration, "spotultra-mcp", { present: false });
  for (const kind of ["unmanaged", "unavailable", "unreadable"]) {
    formatCorpusStatus(configuration, "spotultra-mcp", { present: true, inspection, repository: { kind } });
  }
  for (const checked of ["", undefined]) {
    const reply = formatCorpusStatus(configuration, "spotultra-mcp", { present: true, inspection, repository: { ...repository, details: { ...repository.details, checked } } });
    assert.equal(reply.update.check_due, true);
  }
});

test("injected two-argument Git failures are classified before presentation and retain cleanup details", async (t) => {
  const root = await temporary(t, "corpus-injected-failure-");
  const configured = { ...settings, failure_output: { ...settings.failure_output, access: ["denied"], network: ["offline"] } };
  for (const [output, timedOut, reason] of [
    ["denied offline", false, "access"], ["offline", false, "network"],
    ["denied offline", true, "timeout"], ["unknown", false, "other"],
  ]) {
    const failure = new GitFailure(output, timedOut);
    const workflows = createCorpusWorkflows({ unsafe: () => false, clone: async () => { throw failure; } });
    const input = { data_root: root, directory: "_operations", repository: "fixture", settings: configured, inspector: {} };
    const target = join(root, input.directory);
    await assert.rejects(workflows.setup(input, {}), (error) => {
      assert.ok(error instanceof CorpusRetrievalFailure);
      assert.equal(error.failure, failure);
      assert.equal(error.reason, reason);
      const retained = error.withDetails({ cleanup_error: { stage: "cleanup" } });
      const reply = formatCorpusFailure({ ...configured, failure_output: { ...configured.failure_output, access: [], network: [] } }, retained, {}, target);
      assert.equal(reply.error.reason, reason);
      assert.equal(reply.error.git_output, output);
      assert.equal(reply.error.cleanup_error.stage, "cleanup");
      if (reason === "access" || reason === "network") assert.ok(reply.error.message.includes(settings.messages.reasons[reason]));
      return true;
    });
  }
});
