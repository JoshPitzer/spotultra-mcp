import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test, { mock } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import { GatewayError } from "@spotultra/gateway-core";
import { temporary } from "./corpus-fixture.mjs";

const settings = JSON.parse(await fs.readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
let renameFailure;
mock.module("node:fs/promises", { namedExports: {
  ...fs,
  rename: async (...args) => { if (renameFailure !== undefined) throw renameFailure; return fs.rename(...args); },
} });
const { relocate: inspectRelocation, RelocationRefusal } = await import("../dist/data/relocation.js");
const { relocate } = await import("../dist/presentation/relocation.js");
const { DiagnosticLocationUnavailable, saveDiagnostic } = await import("../dist/data/diagnostics.js");
const { createDiagnosticStore } = await import("../dist/presentation/diagnostics.js");

test("data inspection and transfer services never reach instruction or presentation modules", async () => {
  const root = fileURLToPath(new URL("../src/", import.meta.url));
  const visited = new Set();
  async function visit(file) {
    if (visited.has(file) || !file.endsWith(".ts")) return;
    visited.add(file);
    const ast = parse(await fs.readFile(file, "utf8"), { sourceType: "module", plugins: ["typescript"] });
    for (const node of ast.program.body) {
      if (!["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(node.type) || !node.source || node.importKind === "type" || node.exportKind === "type") continue;
      if (node.type === "ImportDeclaration" && node.specifiers.length > 0 && node.specifiers.every((specifier) => specifier.importKind === "type")) continue;
      const specifier = node.source.value;
      if (!specifier.startsWith(".")) continue;
      const target = resolve(dirname(file), specifier.replace(/\.js$/u, ".ts"));
      assert.equal(/[/](?:instructions|presentation|composition)[/]/u.test(target), false, `${file} -> ${target}`);
      await visit(target);
    }
  }
  for (const file of ["status", "relocation", "diagnostics", "cli-registration", "sync-notice", "long-paths", "corpus-presentation"]) await visit(join(root, "data", `${file}.ts`));
  await visit(join(root, "shared", "launcher.ts"));
});

async function fixture(t) {
  const root = await temporary(t, "data-presentation-");
  const from = join(root, "old folder"), to = join(root, "new folder");
  await fs.mkdir(from);
  await fs.writeFile(join(from, "notes.txt"), "keep");
  return { from, to, choice: "move", layout: settings.data, record: join(root, "record.json"), program: "node cli.mjs", flags: settings.cli.flags, reasons: settings.data_messages.reasons };
}

test("relocation produces factual snapshots and refusals without CLI inputs", async (t) => {
  const input = await fixture(t);
  const neutral = { from: input.from, to: input.to, choice: "none", layout: input.layout };
  await assert.rejects(inspectRelocation(neutral), (error) => {
    assert.ok(error instanceof RelocationRefusal);
    assert.deepEqual(error.facts, { from: input.from, to: input.to, entries: ["notes.txt"] });
    assert.equal(error.code, "data_move_choice_required");
    return true;
  });
  assert.deepEqual(await inspectRelocation({ ...neutral, choice: "leave" }), { previous_data_root: { path: input.from, user_content: ["notes.txt"], safe_to_delete: false } });
  const moved = await inspectRelocation({ ...neutral, choice: "move" });
  assert.deepEqual(moved, { moved: { state: "moved", from: input.from, to: input.to, method: "renamed", old_folder: "removed" } });
  assert.equal(await fs.readFile(join(input.to, "notes.txt"), "utf8"), "keep");
});

test("relocation presentation preserves the complete choice-required refusal", async (t) => {
  const input = await fixture(t);
  const argument = process.platform === "win32" ? `"${input.to}"` : `'${input.to}'`;
  await assert.rejects(relocate({ ...input, choice: "none" }), (error) => {
    assert.ok(error instanceof GatewayError);
    assert.equal(error.code, "data_move_choice_required");
    assert.equal(error.message, `The recorded spotultra-data in ${input.from} holds notes.txt. Run node cli.mjs setup --data-home ${argument} --move-data to move it to ${input.to}, together with the installed corpus so nothing is downloaded again. Or add --leave-old-data instead to start a new folder in ${input.to} and leave ${input.from} as it is.`);
    assert.equal(error.details, undefined);
    return true;
  });
});

test("relocation presentation keeps filesystem code mappings, empty-code mappings and fallback text", async (t) => {
  const input = await fixture(t);
  t.after(() => { renameFailure = undefined; });
  for (const [failure, reasons, reason] of [
    [Object.assign(new Error("private details"), { code: "EACCES", toString() { throw new Error("must remain lazy"); } }), { EACCES: "access denied" }, "access denied"],
    [new Error("private details"), { "": "unknown failure" }, "unknown failure"],
    [Object.assign(new Error("private details"), { code: "OTHER" }), {}, "OTHER"],
    [new Error("private details"), {}, "Error: private details"],
  ]) {
    renameFailure = failure;
    await assert.rejects(relocate({ ...input, reasons }), (error) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.code, "data_move_failed");
      assert.equal(error.message, `spotultra-data could not be moved from ${input.from} to ${input.to}: ${reason}. Close programs that use files in ${input.from}, such as the MCP client, and try again.`);
      return true;
    });
    assert.equal(await fs.readFile(join(input.from, "notes.txt"), "utf8"), "keep");
  }
});

test("diagnostic storage is factual while its adapter preserves the home-required error", async (t) => {
  await assert.rejects(saveDiagnostic(undefined, {}), DiagnosticLocationUnavailable);
  const configuration = { settings, data_location_path: "record.json", entry_path: "cli.mjs" };
  await assert.rejects(createDiagnosticStore(configuration).save({}), (error) => {
    assert.ok(error instanceof GatewayError);
    assert.equal(error.code, "data_home_required");
    assert.equal(error.message, "Choose where spotultra-data lives: run node cli.mjs setup --data-home <path>, or set SPOTULTRA_DATA_HOME=<path> and run node cli.mjs setup. Setup creates spotultra-data inside <path> (or uses <path> itself when it is already named spotultra-data) and remembers the choice for later launches.");
    return true;
  });
  const root = await temporary(t, "diagnostic-storage-");
  const path = await saveDiagnostic(root, { finding: "fixture" });
  assert.deepEqual(JSON.parse(await fs.readFile(path, "utf8")), { finding: "fixture" });
});

test("complete data status, notices and platform guidance match the committed presentation fixtures", async () => {
  const { dataStatus, downloadsNotice, dataLocationWarning } = await import("../dist/presentation/data-status.js");
  const { syncFolderWarning, syncFolderRefusal } = await import("../dist/presentation/sync-notice.js");
  const { longPathWarning } = await import("../dist/presentation/long-paths.js");
  const configuration = { settings, entry_path: "/installed/cli.mjs", data_location_path: "/state/data-location.json" };
  const cases = JSON.parse(await fs.readFile(new URL("./fixtures/data-presentation.json", import.meta.url), "utf8"));
  for (const fixture of cases) {
    if (fixture.kind === "status") {
      assert.deepEqual(dataStatus(configuration, fixture.location), fixture.expected);
      assert.equal(downloadsNotice(configuration, fixture.location), fixture.notice);
    } else if (fixture.kind === "location_warning") {
      assert.deepEqual(dataLocationWarning(configuration), fixture.expected);
    } else {
      const input = { data_root: fixture.finding.data_root, program: "node cli.mjs", flags: settings.cli.flags, system: { platform: fixture.platform } };
      if (fixture.kind === "sync") {
        assert.deepEqual(syncFolderWarning(fixture.finding, input), fixture.expected);
        const explicit = { ...input, system: { get platform() { throw new Error("explicit platform must avoid the system fallback"); } } };
        assert.deepEqual(syncFolderWarning(fixture.finding, explicit, fixture.platform), fixture.expected);
        const explicitRefusal = syncFolderRefusal(fixture.finding, explicit, fixture.platform);
        assert.deepEqual({ code: explicitRefusal.code, message: explicitRefusal.message, details: explicitRefusal.details }, fixture.refusal);
        const refusal = syncFolderRefusal(fixture.finding, input);
        assert.deepEqual({ code: refusal.code, message: refusal.message, details: refusal.details }, fixture.refusal);
      } else {
        assert.deepEqual(longPathWarning(fixture.finding, input), fixture.expected);
      }
    }
  }
});
