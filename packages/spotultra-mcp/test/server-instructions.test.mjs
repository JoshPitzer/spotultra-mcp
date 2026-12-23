import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { serverInstructions } from "../dist/server/instructions.js";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const runtime = JSON.parse(await readFile(join(packageRoot, "config", "runtime.json"), "utf8"));
const files = runtime.instructions_files;
const shipped = join(packageRoot, files.package.spotultra, "api-operations");
const apiTools = JSON.parse(await readFile(new URL("../../servers/api-operations/config/tools.json", import.meta.url), "utf8")).tools;
const dimensionNames = JSON.parse(await readFile(new URL("../../server-core/config/catalog/search.json", import.meta.url), "utf8")).dimensions.names;
const dimensionDefinitions = JSON.parse(await readFile(new URL("../../servers/api-operations/config/server/dimensions.json", import.meta.url), "utf8")).definitions;
const own = "spotultra/api-operations";

async function folders(t) {
  const root = await mkdtemp(join(tmpdir(), "server-instructions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const api = join(root, "package", files.package.spotultra, "api-operations");
  await mkdir(join(api, "operation_run"), { recursive: true });
  await writeFile(join(api, "index.json"), JSON.stringify({ operation_run: ["read", "confirm"], operation_call: ["id"] }));
  await writeFile(join(api, "server.md"), "# api-operations");
  await writeFile(join(api, "operation_run", "tool.md"), "# run");
  await writeFile(join(api, "operation_run", "read.md"), "# read");
  await writeFile(join(api, "operation_run", "confirm.md"), "# confirm");
  const powerbi = join(root, "corpus", files.corpus.microsoft, "powerbi");
  await mkdir(join(powerbi, "ExecuteQuery"), { recursive: true });
  await writeFile(join(powerbi, "index.json"), JSON.stringify({ ExecuteQuery: ["daxQueries"] }));
  await writeFile(join(powerbi, "server.md"), "# powerbi");
  await writeFile(join(powerbi, "ExecuteQuery", "tool.md"), "# execute");
  await writeFile(join(powerbi, "ExecuteQuery", "daxQueries.md"), "# dax");
  return serverInstructions({ settings: { instructions_files: files }, package_root: join(root, "package"), corpus_root: join(root, "corpus") });
}

test("a server_id alone returns that server's server.md, with the tool.md of its only tool", async (t) => {
  const call = await folders(t);
  assert.deepEqual(await call({ server_id: own }), { server_id: own, instructions: "# api-operations" });
  assert.deepEqual(await call({ server_id: "microsoft/powerbi" }), { server_id: "microsoft/powerbi", instructions: "# powerbi", tool: "ExecuteQuery", tool_instructions: "# execute" });
});

test("a tool returns its tool.md, for a package server and a corpus server alike", async (t) => {
  const call = await folders(t);
  assert.deepEqual(await call({ server_id: own, tool: "operation_run" }), { server_id: own, tool: "operation_run", instructions: "# run" });
  assert.deepEqual(await call({ server_id: "microsoft/powerbi", tool: "ExecuteQuery" }), { server_id: "microsoft/powerbi", tool: "ExecuteQuery", instructions: "# execute" });
});

test("a tool with parameters returns each parameter's file and not tool.md", async (t) => {
  const call = await folders(t);
  assert.deepEqual(await call({ server_id: "microsoft/powerbi", tool: "ExecuteQuery", parameter: ["daxQueries"] }), { server_id: "microsoft/powerbi", tool: "ExecuteQuery", parameters: { daxQueries: "# dax" } });
  assert.deepEqual(await call({ server_id: own, tool: "operation_run", parameter: ["read", "nope"] }), {
    server_id: own, tool: "operation_run", parameters: { read: "# read" }, not_available: ["nope"], available: ["read", "confirm"],
  });
});

test("an unknown tool is refused with the server's tools", async (t) => {
  const call = await folders(t);
  for (const tool of ["nope", "../operation_run"]) {
    await assert.rejects(call({ server_id: own, tool }), (error) => error.code === "tool_unknown" && JSON.stringify(error.details.tools) === JSON.stringify(["operation_run", "operation_call"]));
  }
});

test("an unknown server_id is refused with the servers", async (t) => {
  const call = await folders(t);
  for (const server_id of ["microsoft/nope", "spotultra/../api-operations", undefined]) {
    await assert.rejects(call(server_id === undefined ? {} : { server_id }), (error) => error.code === "server_unknown" && JSON.stringify(error.details.servers) === JSON.stringify([own, "microsoft/powerbi"]));
  }
});

test("the shipped api-operations index lists every tool with top-level parameters in schema order, each has its file, and the tool page names every parameter it leaves out", async () => {
  const index = JSON.parse(await readFile(join(shipped, files.index_file), "utf8"));
  assert.deepEqual(Object.keys(index), apiTools.map((tool) => tool.name));
  await readFile(join(shipped, files.server_file + files.extension), "utf8");
  for (const tool of apiTools) {
    const properties = Object.keys(tool.input_schema.properties);
    const listed = index[tool.name];
    assert.deepEqual(listed, properties.filter((name) => listed.includes(name)), tool.name);
    const page = await readFile(join(shipped, tool.name, files.tool_file + files.extension), "utf8");
    for (const name of listed) await readFile(join(shipped, tool.name, name + files.extension), "utf8");
    for (const name of properties.filter((property) => !listed.includes(property))) assert.ok(page.includes(`\`${name}\``) || page.includes(`"${name}":`), `${tool.name} ${name}`);
  }
});

test("the shipped dimensions page tabulates the dimension names in order, with the questions, definitions and defaults api-operations states", async () => {
  const page = await readFile(join(shipped, "operation_search", "dimensions" + files.extension), "utf8");
  const rows = page.split("\n").filter((line) => /^\| \d+ \|/u.test(line)).map((line) => line.slice(2, -2).split(" | "));
  assert.deepEqual(rows.map(([position]) => position), dimensionNames.map((_name, index) => String(index + 1)));
  assert.deepEqual(rows.map(([, name]) => name), dimensionNames.map((name) => `\`${name}\``));
  for (const [, name, question, definition, fallback] of rows) {
    const stated = dimensionDefinitions[name.slice(1, -1)];
    assert.equal(question, stated.question, name);
    assert.equal(definition, stated.definition, name);
    assert.equal(fallback, stated.required === true ? "None: always give one." : `\`${stated.default === null ? "null" : stated.default}\``, name);
  }
});

test("the shipped operation_plan lists instructions define every condition form api-operations names in a reply, and the tool page leaves them out", async () => {
  const formNames = Object.values(JSON.parse(await readFile(new URL("../../servers/api-operations/config/planning/refs.json", import.meta.url), "utf8")).condition_forms);
  const page = await readFile(join(shipped, "operation_plan", "lists" + files.extension), "utf8");
  const tool = await readFile(join(shipped, "operation_plan", files.tool_file + files.extension), "utf8");
  assert.equal(tool.includes("### "), false);
  const sections = Object.fromEntries(page.split(/^### /mu).slice(1).map((part) => [part.slice(1, part.indexOf("`", 1)), part]));
  assert.deepEqual(Object.keys(sections).sort(), [...formNames].sort());
  assert.match(sections.expressions, /\$coalesce/u);
  assert.match(sections.bounds, /Bounds are exclusive.*whole day in UTC.*"or_absent": true beside a bound adds them/u);
  assert.match(sections.several_values, /a record without the field is selected too/u);
  assert.match(sections.several_values, /no element has any of them/u);
  assert.match(sections.fragment, /part of a name selects nothing/u);
  for (const pattern of [/at least one record/u, /where form never means the latest/u, /conditions gives how many conditions/u, /expand: \[\{"list"/u, /latest: true/u, /complete_below, it is decided only when fewer records than that are read, and a date bound does not change that/u, /retained_from, only within the window that field keeps/u, /A where that finds a match is decided, and so is latest_where when that list's ordering shows includes_newest/u, /operation_describe of that operation also shows fields under value_sources\.lists/u]) assert.match(sections.child_list, pattern);
});
