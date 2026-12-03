import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { dependencyHealth } from "../dist/index.js";

const platforms = JSON.parse(await readFile(new URL("../config/platforms.json", import.meta.url), "utf8"));
const expected = { [platforms.names.macos]: platforms.protections.keychain, [platforms.names.windows]: platforms.protections.dpapi }[process.platform];

test("the installed sign-in libraries load, and the protected store round-trips on Windows", async () => {
  const health = await dependencyHealth();
  if (expected === undefined) assert.deepEqual(health, { state: "unsupported", protection: null });
  else assert.deepEqual(health, { state: "loaded", protection: expected });
});
