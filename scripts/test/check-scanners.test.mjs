import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import sourcePolicy from "../../tooling/source.json" with { type: "json" };
import literalPolicy from "../../tooling/literals.json" with { type: "json" };

const repo = fileURLToPath(new URL("../../", import.meta.url));

async function workspace(t, name, policy) {
  const root = await mkdtemp(join(tmpdir(), "scanners-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["scripts", "tooling", "second", "first"]) await mkdir(join(root, folder));
  for (const entry of await readdir(join(repo, "scripts"))) {
    if (entry.endsWith(".mjs")) await copyFile(join(repo, "scripts", entry), join(root, "scripts", entry));
  }
  await copyFile(join(repo, "tooling/boundaries.json"), join(root, "tooling/boundaries.json"));
  await writeFile(join(root, "tooling", name + ".json"), JSON.stringify({ ...policy, roots: ["second", "first"] }));
  await symlink(join(repo, "node_modules"), join(root, "node_modules"), "dir");
  return root;
}

function check(root, name) {
  const result = spawnSync(process.execPath, ["scripts/check-" + name + ".mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(result.error, undefined);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test("source scanning preserves roots, depth-first diagnostics, skipped folders and non-directory entries", async (t) => {
  const root = await workspace(t, "source", sourcePolicy);
  assert.deepEqual(check(root, "source"), { status: 0, stdout: sourcePolicy.messages.clean + "\n", stderr: "" });
  await mkdir(join(root, "second/a"));
  await writeFile(join(root, "second/a/nested.ts"), "// nested\nexport {};");
  await writeFile(join(root, "second/z.ts"), "// sibling\nexport {};");
  await writeFile(join(root, "first/a.ts"), "// next root\nexport {};");
  await writeFile(join(root, "second/ignored.txt"), "not valid source");
  for (const folder of sourcePolicy.skippedFolders) {
    await mkdir(join(root, "second", folder));
    await writeFile(join(root, "second", folder, "broken.ts"), "not valid source");
  }
  await symlink(join(root, "second/a/nested.ts"), join(root, "first/b.ts"));
  await symlink(join(root, "second/a"), join(root, "first/ignored-directory"), "dir");
  const files = ["second/a/nested.ts", "second/z.ts", "first/a.ts", "first/b.ts"];
  assert.deepEqual(check(root, "source"), {
    status: 1,
    stdout: "",
    stderr: files.map((file) => file + ": code comments are forbidden\n").join(""),
  });
});

test("literal scanning preserves root and depth-first order, includes nested folders, and filters extensions", async (t) => {
  const root = await workspace(t, "literals", literalPolicy);
  assert.deepEqual(check(root, "literals"), { status: 0, stdout: literalPolicy.labels.clean + "\n", stderr: "" });
  await mkdir(join(root, "second/a/node_modules"), { recursive: true });
  await writeFile(join(root, "second/a/node_modules/nested.ts"), 'export const value = "nested";');
  await writeFile(join(root, "second/z.ts"), "export const value = 42;");
  await writeFile(join(root, "first/a.ts"), 'export const value = "last";');
  await writeFile(join(root, "second/ignored.mjs"), "not valid source");
  await symlink(join(root, "second/z.ts"), join(root, "first/b.ts"));
  await symlink(join(root, "second/a"), join(root, "first/ignored-directory"), "dir");
  assert.deepEqual(check(root, "literals"), {
    status: 1,
    stdout: "",
    stderr: 'second/a/node_modules/nested.ts:1: string literal "nested"\nsecond/z.ts:1: numeric literal 42\nfirst/a.ts:1: string literal "last"\nfirst/b.ts:1: numeric literal 42\n4 data literals found\n',
  });
});
