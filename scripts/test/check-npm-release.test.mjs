import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("release identity keeps tag checks conditional and compares exact beta identities", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "release-identity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["scripts", "tooling", "packages/spotultra-mcp"]) {
    await mkdir(join(root, folder), { recursive: true });
  }
  for (const path of ["scripts/check-npm-release.mjs", "tooling/release-identity.json"]) {
    await copyFile(new URL("../../" + path, import.meta.url), join(root, path));
  }
  for (const [version, refType, refName, status] of [
    ["1.0.0", "branch", "main", 0],
    ["0.12.3", "tag", "v0.12.3", 0],
    ["0.12.3", "tag", "v0.12.4", 1],
    ["0.12.3", "tag", "0.12.3", 1],
    ["0.0.1", "tag", "v0.0.1", 1],
    ["0.01.2", "tag", "v0.01.2", 1],
    ["1.0.0", "tag", "v1.0.0", 1],
    ["0.1٢.٣", "tag", "v0.1٢.٣", 1],
  ]) {
    await writeFile(join(root, "packages/spotultra-mcp/package.json"), JSON.stringify({
      name: "spotultra-mcp", version,
      repository: { url: "git+https://github.com/JoshPitzer/spotultra-mcp.git" },
    }));
    await writeFile(join(root, "package-lock.json"), JSON.stringify({
      packages: { "packages/spotultra-mcp": { version } },
    }));
    const result = spawnSync(process.execPath, [join(root, "scripts/check-npm-release.mjs")], {
      cwd: tmpdir(), encoding: "utf8",
      env: { ...process.env, GITHUB_REF_TYPE: refType, GITHUB_REF_NAME: refName },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, status, JSON.stringify({ version, refType, refName }) + result.stderr);
    assert.equal(result.stdout, status === 0 ? `Release identity verified: spotultra-mcp@${version}\n` : "");
    if (status !== 0) assert.match(result.stderr, /AssertionError/u);
  }
});
