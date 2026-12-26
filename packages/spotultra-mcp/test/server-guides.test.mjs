import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { offlineInstructions } from "./support/offline-instructions.mjs";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const read = async (...path) => JSON.parse(await readFile(join(packageRoot, ...path), "utf8"));
const runtime = await read("config", "runtime.json");

test("a server page carries the tool's own page when the server has one tool, and only then", async () => {
  const instructions = offlineInstructions({ settings: { instructions_files: runtime.instructions_files }, package_root: packageRoot, corpus_root: fileURLToPath(new URL("./fixtures/server-guides", import.meta.url)) });
  assert.deepEqual(await instructions({ server_id: "microsoft/single" }), { server_id: "microsoft/single", instructions: "About single.", tool: "ask", tool_instructions: "How to ask." });
  assert.deepEqual(await instructions({ server_id: "microsoft/several" }), { server_id: "microsoft/several", instructions: "About several." });
});

test("the opening instructions name what every shipped server is for, except one that offers the tools of another", async () => {
  const { upstreams } = await read("data", "microsoft-upstreams.json");
  const named = upstreams.filter((upstream) => upstream.used_for !== undefined).map((upstream) => upstream.id);
  assert.ok(runtime.instructions.includes("{servers}"));
  assert.deepEqual(upstreams.map((upstream) => upstream.id).filter((id) => !named.includes(id) && !named.some((other) => id.startsWith(`${other}-`))), []);
});
