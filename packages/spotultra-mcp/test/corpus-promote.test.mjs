import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { temporary } from "./corpus-fixture.mjs";
import { promoteCorpus } from "../dist/data/corpus-promote.js";

for (const code of ["EPERM", "EACCES", "EBUSY"]) {
  test(`Windows promotion retries transient ${code} without discarding the validated source`, async (t) => {
    const root = await temporary(t, "corpus promotion spaces-");
    const source = join(root, "staging"), target = join(root, "_operations");
    await mkdir(source); await writeFile(join(source, "validated"), "keep");
    const delays = []; let attempts = 0;
    await promoteCorpus(source, target, { platform: "win32", wait: async (ms) => delays.push(ms), move: async () => {
      attempts += 1;
      assert.equal(await readFile(join(source, "validated"), "utf8"), "keep");
      if (attempts < 3) throw Object.assign(new Error(), { code });
    } });
    assert.equal(attempts, 3); assert.deepEqual(delays, [100, 250]);
  });
}

test("Windows retries are bounded and unrelated or non-Windows failures are immediate", async (t) => {
  const root = await temporary(t, "corpus promote-");
  for (const [platform, code, expected] of [["win32", "EPERM", 4], ["win32", "ENOSPC", 1], ["darwin", "EPERM", 1]]) {
    let attempts = 0;
    await assert.rejects(promoteCorpus(root, join(root, "missing"), { platform, wait: async () => {}, move: async () => {
      attempts += 1; throw Object.assign(new Error(), { code });
    } }), { code });
    assert.equal(attempts, expected);
  }
});

test("a destination appearing during retry is preserved and never replaced", async (t) => {
  const root = await temporary(t, "corpus promote-"); const target = join(root, "_operations"); let attempts = 0;
  await assert.rejects(promoteCorpus(root, target, { platform: "win32", move: async () => {
    attempts += 1; throw Object.assign(new Error(), { code: "EPERM" });
  }, wait: async () => { await mkdir(target); await writeFile(join(target, "user-content"), "keep"); } }), { code: "EEXIST" });
  assert.equal(attempts, 1); assert.equal(await readFile(join(target, "user-content"), "utf8"), "keep");
});
