import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import policy from "../../tooling/boundaries.json" with { type: "json" };

const repo = fileURLToPath(new URL("../../", import.meta.url));

test("external import-equals aliases follow folder order and namespace aliases stay local", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "req03-boundaries-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["scripts", "tooling"]) await mkdir(join(root, folder));
  for (const path of ["scripts/check-boundaries.mjs", "scripts/diagnostic-text.mjs", "tooling/boundaries.json"]) await copyFile(join(repo, path), join(root, path));
  await symlink(join(repo, "node_modules"), join(root, "node_modules"), "dir");
  for (const folder of Object.values(policy.folders)) {
    const path = join(policy.packagesFolder, folder);
    await mkdir(join(root, path, policy.sourceFolder), { recursive: true });
    await copyFile(join(repo, path, "package.json"), join(root, path, "package.json"));
  }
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
