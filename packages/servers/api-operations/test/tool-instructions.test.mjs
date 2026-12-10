import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { operationHandlers } from "../dist/src/server/operations.js";

const shipped = new URL("../../../spotultra-mcp/config/instructions/servers/spotultra/api-operations/", import.meta.url);
const tools = JSON.parse(await readFile(new URL("../config/tools.json", import.meta.url), "utf8")).tools;

async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), "tool-instructions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "operation_run"));
  await writeFile(join(root, "index.json"), JSON.stringify({ operation_run: ["read", "confirm"], operation_call: ["id"] }));
  await writeFile(join(root, "operation_run", "tool.md"), "# run");
  await writeFile(join(root, "operation_run", "read.md"), "# read");
  await writeFile(join(root, "operation_run", "confirm.md"), "# confirm");
  return { instructions_root: root };
}

const call = (runtime, request) => operationHandlers.tool_instructions(runtime, request);

test("a tool alone returns its tool.md", async (t) => {
  assert.deepEqual(await call(await folder(t), { tool: "operation_run" }), { tool: "operation_run", instructions: "# run" });
});

test("a tool with parameters returns each parameter's file and not tool.md", async (t) => {
  assert.deepEqual(await call(await folder(t), { tool: "operation_run", parameter: ["read", "confirm"] }), { tool: "operation_run", parameters: { read: "# read", confirm: "# confirm" } });
});

test("unknown parameters are named beside the ones found, with the tool's available parameters", async (t) => {
  assert.deepEqual(await call(await folder(t), { tool: "operation_run", parameter: ["read", "nope"] }), {
    tool: "operation_run", parameters: { read: "# read" }, not_available: ["nope"], available: ["read", "confirm"],
  });
  assert.deepEqual(await call(await folder(t), { tool: "operation_run", parameter: ["nope"] }), {
    tool: "operation_run", parameters: {}, not_available: ["nope"], available: ["read", "confirm"],
  });
});

test("an unknown tool is refused with the tools that have instructions", async (t) => {
  const runtime = await folder(t);
  for (const tool of ["nope", "../operation_run", undefined]) {
    await assert.rejects(call(runtime, tool === undefined ? {} : { tool }), (error) => error.code === "tool_unknown" && JSON.stringify(error.details.tools) === JSON.stringify(["operation_run", "operation_call"]));
  }
});

test("without an instructions folder the tool says it is unavailable", async () => {
  await assert.rejects(call({}, { tool: "operation_run" }), { code: "instructions_unavailable" });
});

test("the shipped index lists every other tool with exactly its top-level parameters, and each has its files", async () => {
  const index = JSON.parse(await readFile(new URL("index.json", shipped), "utf8"));
  const expected = Object.fromEntries(tools.filter((tool) => tool.name !== "tool_instructions").map((tool) => [tool.name, Object.keys(tool.input_schema.properties)]));
  assert.deepEqual(index, expected);
  for (const [tool, parameters] of Object.entries(index)) {
    for (const name of ["tool", ...parameters]) await readFile(new URL(`${tool}/${name}.md`, shipped), "utf8");
  }
});
