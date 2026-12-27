import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test, { mock } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import { temporary, write } from "./corpus-fixture.mjs";
import { CorpusRefusal, CorpusRetrievalFailure, NpmFailure } from "../dist/data/corpus-errors.js";
import { corpusFiles } from "../dist/data/corpus-files.js";
import { corpusMaintenanceValues, formatCorpusFailure, formatCorpusOutcome, formatCorpusStatus } from "../dist/data/corpus-presentation.js";
import { corpusRecords } from "../dist/data/corpus-record.js";

const settings = JSON.parse(await fs.readFile(new URL("../config/runtime.json", import.meta.url), "utf8")).corpus;
const previous = "0.1.0", next = "0.2.0";
let cleanupFailure = false, refusePromotion = () => false;
mock.module("node:fs/promises", { namedExports: {
  ...fs,
  rm: async (path, options) => {
    if (cleanupFailure && String(path).includes(settings.staging_prefix)) throw Object.assign(new Error("private filesystem detail"), { code: "EACCES", syscall: "rm" });
    return fs.rm(path, options);
  },
  rename: async (from, to) => {
    if (refusePromotion(from, to)) throw Object.assign(new Error("private filesystem detail"), { code: "EXDEV", syscall: "rename" });
    return fs.rename(from, to);
  },
} });
const { createCorpusWorkflows } = await import("../dist/data/corpus-workflows.js");

async function content(root, version) {
  await write(root, "package.json", JSON.stringify({ version }));
  await write(root, "fabric/1/contract.json", version);
  return root;
}

function source(events, version = next) {
  return {
    resolve: async (requested) => { events.push(["resolve", requested]); return version; },
    download: async (chosen, directory) => { events.push(["download", chosen]); return content(join(directory, "package"), chosen); },
  };
}

function inspector(events, valid = true) {
  return {
    inspect: async () => { events.push(["inspect"]); return { valid, problem: "incompatible" }; },
    revision: async () => { events.push(["revision"]); return { operations: ["fabric/1"], retired: [] }; },
    change: (_before, _after, paths) => { events.push(["change", paths]); return { added: [], removed: [], changed: ["fabric/1"], retired: [] }; },
  };
}

async function maintained(t, events, valid) {
  const data = await temporary(t, "corpus-boundary-");
  const root = await content(join(data, "_operations"), previous);
  await corpusRecords.write(root, { requested: "latest", checked: "2026-01-01T00:00:00.000Z", available: previous, files: await corpusFiles(root) });
  const configuration = { corpus_root: root, corpus_source: "installed", data_home: data, settings: { corpus: settings } };
  return { data, root, configuration, program: "spotultra-mcp", inspector: inspector(events, valid), base: corpusMaintenanceValues(configuration, "spotultra-mcp") };
}

test("an update validates the new version before it replaces the installed one, and returns an outcome without a message", async (t) => {
  const events = [], input = await maintained(t, events);
  const outcome = await createCorpusWorkflows(source(events), corpusRecords).update(input, input.base);
  assert.equal(outcome.result.kind, "updated");
  assert.equal("message" in outcome.result, false);
  assert.deepEqual(events, [["resolve", "latest"], ["download", next], ["inspect"], ["revision"], ["revision"], ["change", ["fabric/1/contract.json", "package.json"]]]);
  assert.equal(await corpusRecords.version(input.root), next);
  assert.deepEqual((await corpusRecords.read(input.root)).files, await corpusFiles(input.root));
  assert.deepEqual(await fs.readdir(input.data), ["_operations"]);
  const reply = formatCorpusOutcome(settings, outcome, input.base, input.configuration);
  assert.deepEqual(Object.keys(reply), ["path", "state", "version", "previous", "changes", "message"]);
  assert.equal(reply.message, `The corpus was updated from version ${previous} to ${next}: 0 operations added, 0 removed, 1 changed and 0 retired by Microsoft (1 before, 1 after). Tell the user what changed. The MCP client must be restarted before the server uses the new corpus.`);
});

test("a rejected update leaves the installed files alone", async (t) => {
  const events = [], input = await maintained(t, events, false), before = await corpusFiles(input.root);
  await assert.rejects(createCorpusWorkflows(source(events), corpusRecords).update(input, input.base), (error) => {
    assert.ok(error instanceof CorpusRefusal);
    const reply = formatCorpusFailure(settings, error, input.base, input.root);
    assert.equal(reply.error.code, "corpus_update_invalid");
    assert.equal(reply.error.message, `Version ${next} of ${settings.package} is not usable, so the update was not applied and version ${previous} stays installed: incompatible`);
    return true;
  });
  assert.deepEqual(await corpusFiles(input.root), before);
  assert.deepEqual(await fs.readdir(input.data), ["_operations"]);
});

test("an update that cannot be put in place puts the installed version back", async (t) => {
  const events = [], input = await maintained(t, events), before = await corpusFiles(input.root);
  refusePromotion = (from) => String(from).endsWith("package");
  try { await assert.rejects(createCorpusWorkflows(source(events), corpusRecords).update(input, input.base), (error) => error.key === "filesystem_failed" && error.details.stage === "promote"); }
  finally { refusePromotion = () => false; }
  assert.deepEqual(await corpusFiles(input.root), before);
  assert.deepEqual(await fs.readdir(input.data), ["_operations"]);
});

test("retrieval failures are classified before presentation and retain a cleanup failure", async (t) => {
  const root = await temporary(t, "corpus-retrieval-cleanup-");
  const input = { data_root: root, directory: "_operations", settings, inspector: {} };
  const target = join(root, input.directory), base = { program: "spotultra-mcp", package: settings.package, data_root_argument: root, path: target };
  cleanupFailure = true;
  try {
    for (const [code, timedOut, reason] of [["E403", false, "access"], ["ENOTFOUND", false, "network"], ["E403", true, "timeout"], ["EODD", false, "other"], [undefined, false, "other"]]) {
      const failure = new NpmFailure(`npm error code ${code}\nnpm error fixture retrieval failed`, code, timedOut);
      const workflows = createCorpusWorkflows({ ...source([]), download: async () => { throw failure; } }, corpusRecords);
      await assert.rejects(workflows.setup(input, base), (error) => {
        assert.ok(error instanceof CorpusRetrievalFailure);
        const reply = formatCorpusFailure(settings, error, base, target);
        assert.equal(reply.error.code, "corpus_retrieve_failed");
        assert.equal(reply.error.reason, reason);
        assert.equal(reply.error.npm_output, failure.output);
        if (reason === "other") assert.match(reply.error.message, /npm reported: "fixture retrieval failed"/u);
        assert.deepEqual([reply.error.cleanup_error.stage, reply.error.cleanup_error.filesystem_code, reply.error.cleanup_error.target_path], ["cleanup", "EACCES", target]);
        assert.equal(JSON.stringify(reply).includes("private filesystem detail"), false);
        return true;
      });
    }
  } finally { cleanupFailure = false; }
});

test("installation validates and records the version before promotion and removes staging", async (t) => {
  const root = await temporary(t, "corpus-install-order-"), events = [];
  const input = { data_root: root, directory: "_operations", version: "requested", settings, inspector: inspector(events) };
  const outcome = await createCorpusWorkflows(source(events), corpusRecords).setup(input, {});
  const target = join(root, input.directory);
  assert.deepEqual(outcome, { path: target, result: { kind: "installed", version: next, operations: 1 } });
  assert.deepEqual(events, [["resolve", "requested"], ["download", next], ["inspect"], ["revision"]]);
  assert.equal((await corpusRecords.read(target)).requested, "requested");
  assert.deepEqual(await fs.readdir(root), [input.directory]);
});

test("inspection reads the install record only of a corpus setup installed", async (t) => {
  const events = [], input = await maintained(t, events);
  const { status, version, available } = createCorpusWorkflows({}, corpusRecords);
  const inspection = { valid: true };
  const inspect = { inspect: async () => inspection };
  assert.deepEqual(await status({}, inspect), { present: false });
  assert.equal(await available({}), false);
  assert.equal(await version({}), null);
  const external = { ...input.configuration, corpus_source: "option" };
  assert.deepEqual(await status(external, inspect), { present: true, inspection, installation: { kind: "unmanaged" } });
  assert.equal(await version(external), null);
  assert.deepEqual(await status(input.configuration, inspect), { present: true, inspection, installation: { kind: "managed", version: previous, requested: "latest", checked: "2026-01-01T00:00:00.000Z", available: previous } });
  assert.equal(await version(input.configuration), previous);
});

test("status says when a check is due from the time it is rendered", (t) => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  const configuration = { corpus_root: "/corpus", corpus_source: "installed", settings: { corpus: settings } };
  const inspection = { valid: true, operations_usable: true, operations: 2, value_sources: {} };
  t.mock.method(Date, "now", () => now);
  for (const [checked, due] of [
    ["invalid", true], [new Date(now - settings.check_interval_ms).toISOString(), true],
    [new Date(now - settings.check_interval_ms + 1).toISOString(), false], [new Date(now + 1).toISOString(), false],
  ]) {
    const reply = formatCorpusStatus(configuration, "spotultra-mcp", { present: true, inspection, installation: { kind: "managed", version: previous, requested: "latest", checked, available: previous } });
    assert.equal(reply.update.check_due, due);
    const values = { program: "spotultra-mcp", version: previous, last_checked: checked };
    assert.equal(reply.next_step, settings.messages.status[due ? "check_due" : "current"].replace(/\{(\w+)\}/gu, (_, key) => values[key]));
  }
  const unmanaged = formatCorpusStatus(configuration, "spotultra-mcp", { present: true, inspection, installation: { kind: "unmanaged" } });
  assert.equal(unmanaged.next_step, settings.messages.status.ready);
  assert.equal("version" in unmanaged, false);
});

test("directory presence follows symlinks, rejects files and treats stat failures as absent", async (t) => {
  const root = await temporary(t, "corpus-directory-");
  const file = join(root, "file"), link = join(root, "link"), missing = join(root, "missing");
  await fs.writeFile(file, "content");
  await fs.symlink(root, link, "dir");
  const { isDirectory } = await import("../dist/data/directory.js");
  const workflows = createCorpusWorkflows({}, {});
  for (const [path, expected] of [[root, true], [link, true], [file, false], [missing, false], [join(file, "child"), false]]) {
    assert.equal(await isDirectory(path), expected);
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
    if (["corpus-workflows.ts", "corpus-installation.ts", "corpus-maintenance.ts", "corpus-inspection.ts", "corpus-retrieval.ts", "corpus-staging.ts"].includes(file)) {
      assert.equal(imports.some((specifier) => /corpus-(?:npm|record|presentation)\.js$/u.test(specifier) || specifier === "node:child_process" || specifier.includes("/instructions/")), false);
    }
    if (file !== "corpus-workflows.ts") assert.equal(imports.some((specifier) => /corpus-(?:installation|maintenance|inspection)\.js$/u.test(specifier)), false);
    if (file === "corpus-npm.ts" || file === "corpus-record.ts" || file === "corpus-presentation.ts") assert.equal(imports.some((specifier) => /corpus(?:-workflows)?\.js$/u.test(specifier)), false);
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
