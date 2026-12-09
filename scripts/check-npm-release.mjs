import assert from "node:assert/strict";
import releaseIdentity from "../tooling/release-identity.json" with { type: "json" };
import { readFile } from "node:fs/promises";
const pkg = JSON.parse(await readFile(new URL("../packages/spotultra-mcp/package.json", import.meta.url), "utf8"));
const lock = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"));
assert.equal(pkg.name, "spotultra-mcp");
assert.notEqual(pkg.private, true);
assert.equal(lock.packages["packages/spotultra-mcp"].version, pkg.version);
assert.equal(pkg.repository.url, "git+https://github.com/JoshPitzer/spotultra-mcp.git");
if (process.env.GITHUB_REF_TYPE === "tag") {
  assert.match(pkg.version, new RegExp("^" + releaseIdentity.versionPattern + "$", "u"));
  assert.equal(process.env.GITHUB_REF_NAME, releaseIdentity.tagPrefix + pkg.version);
}
console.log(`Release identity verified: ${pkg.name}@${pkg.version}`);
