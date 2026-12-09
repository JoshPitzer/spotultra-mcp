import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import policy from "../../tooling/boundaries.json" with { type: "json" };

const repo = fileURLToPath(new URL("../../", import.meta.url));

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), "boundaries-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["scripts", "tooling"]) await mkdir(join(root, folder));
  for (const path of ["scripts/check-boundaries.mjs", "scripts/diagnostic-text.mjs", "scripts/walk-files.mjs", "tooling/boundaries.json"]) await copyFile(join(repo, path), join(root, path));
  await symlink(join(repo, "node_modules"), join(root, "node_modules"), "dir");
  for (const folder of Object.values(policy.folders)) {
    const path = join(policy.packagesFolder, folder);
    await mkdir(join(root, path, policy.sourceFolder), { recursive: true });
    await copyFile(join(repo, path, "package.json"), join(root, path, "package.json"));
  }
  return root;
}

test("external import-equals aliases follow folder order and namespace aliases stay local", async (t) => {
  const root = await workspace(t);
  const src = join(root, policy.packagesFolder, policy.folders["@spotultra/server-core"], policy.sourceFolder);
  for (const folder of ["execution", "shared", "storage"]) await mkdir(join(src, folder));
  for (const folder of ["shared", "storage"]) await writeFile(join(src, folder, "example.ts"), "export const value = 1; export type Value = number;");
  const input = join(src, "execution", "example.ts");
  async function check(source, status) {
    await writeFile(input, source);
    const result = spawnSync(process.execPath, ["scripts/check-boundaries.mjs"], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, status, source + "\n" + result.stderr);
    if (status !== 0) assert.match(result.stderr, /forbidden folder dependency execution -> storage/);
  }
  for (const [folder, status] of [["shared", 0], ["storage", 1]]) {
    const target = JSON.stringify(`../${folder}/example.js`);
    await check(`import peer = require(${target}); export const value = peer.value;`, status);
    await check(`import type peer = require(${target}); export type Value = peer.Value;`, status);
  }
  await check("namespace Local { export namespace Inner { export const value = 1; } } import Alias = Local.Inner; export const value = Alias.value;", 0);
});

test("authored entries can construct runtimes and lower folders cannot depend on upper folders", async (t) => {
  const root = await workspace(t);
  for (const name of ["@spotultra/server-api-operations", "@spotultra/server-cli"]) {
    const src = join(root, policy.packagesFolder, policy.folders[name], policy.sourceFolder);
    await mkdir(join(src, "server"));
    await writeFile(join(src, "server", "index.ts"), 'import "../runtime.js";');
    if (name === "@spotultra/server-api-operations") {
      await mkdir(join(src, "composition"));
      await writeFile(join(src, "composition", "corpus.ts"), "export {};");
      await writeFile(join(src, "config.ts"), "export {};");
      await writeFile(join(src, "runtime.ts"), 'import "./composition/corpus.js"; import "./config.js";');
    } else await writeFile(join(src, "runtime.ts"), "export {};");
  }
  const run = () => spawnSync(process.execPath, ["scripts/check-boundaries.mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(run().status, 0);
  const api = join(root, policy.packagesFolder, policy.folders["@spotultra/server-api-operations"], policy.sourceFolder);
  await mkdir(join(api, "planning"));
  await writeFile(join(api, "planning", "index.ts"), 'import type { Runner } from "../runs/index.js";');
  const cli = join(root, policy.packagesFolder, policy.folders["@spotultra/server-cli"], policy.sourceFolder);
  await writeFile(join(cli, "runtime.ts"), 'import "./server/config.js";');
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /planning -> runs/);
  assert.match(result.stderr, /runtime -> server/);
});

test("server-core work imports nothing while CLI work can use its lower layers", async (t) => {
  const root = await workspace(t);
  const core = join(root, "packages/server-core/src");
  const cli = join(root, "packages/servers/cli/src");
  for (const dir of [join(core, "storage"), join(core, "work"), join(cli, "work"), join(cli, "layout")]) await mkdir(dir);
  await writeFile(join(core, "storage/example.ts"), "export type Stored = number;");
  await writeFile(join(cli, "layout/example.ts"), "export type Layout = number;");
  await writeFile(join(cli, "work/use.ts"), 'import type { Layout } from "../layout/example.js";');
  const source = join(core, "work/example.ts");
  const check = () => spawnSync(process.execPath, ["scripts/check-boundaries.mjs"], { cwd: root, encoding: "utf8" });
  await writeFile(source, "export type Work = number;");
  assert.equal(check().status, 0);
  for (const entry of [
    'import type { Stored } from "../storage/example.js";',
    'type Stored = import("../storage/example.js").Stored;',
    'export type { Stats } from "node:fs";',
    'import type { Layout } from "@spotultra/server-cli";',
  ]) {
    await writeFile(source, entry);
    const result = check();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /work\/example.ts: import-free folder cannot depend on/);
  }
});
