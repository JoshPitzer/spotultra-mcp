import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { cliEnvironment, corpusRepository } from "./corpus-fixture.mjs";
import { everySection, sections } from "./setup-guidance.mjs";
import { launcherFor } from "../dist/instructions/launcher.js";
import { defaultStateHome } from "../dist/configuration/load.js";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const catalog = JSON.parse(await readFile(new URL("../data/microsoft-upstreams.json", import.meta.url), "utf8"));
const help = settings.help.replaceAll("{corpus_repository}", settings.corpus.repository)
  .replaceAll("{program}", launcherFor(settings, await realpath(cli)))
  .replaceAll("{state_home_default}", defaultStateHome(settings) ?? settings.cli.messages.state_home_unavailable);

async function isolated(t) {
  const home = await mkdtemp(join(tmpdir(), "spotultra-stdio-regression-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = cliEnvironment();
  return { home, env, flags: ["--home", home, "--config", join(home, "profile.json")] };
}

async function clientFor(t) {
  const { home, env, flags } = await isolated(t);
  const parent = await mkdtemp(join(tmpdir(), "spotultra-stdio-data-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const data = join(parent, settings.data.directory);
  await mkdir(data);
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, ...flags, "--data-home", data], env, stderr: "pipe" });
  const client = new Client({ name: "stdio-regression", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(transport, { timeout: 5000, maxTotalTimeout: 5000 });
  const result = await client.listTools();
  assert.deepEqual(result.tools.map((tool) => tool.name), [settings.tool.name, settings.tools.instructions.name, settings.tools.status.name]);
  assert.equal(result.tools[0].annotations.destructiveHint, true);
  return { client, tool: result.tools[0], home };
}

test("CLI help works outside checkout without creating state", async (t) => {
  const { home, env, flags } = await isolated(t);
  const result = await run(process.execPath, [cli, "--help", ...flags], { env, cwd: home });
  assert.equal(result.stdout, help);
  assert.deepEqual(await readdir(home), []);
});

test("help, --help and -h print the same usage", async (t) => {
  const { home, env } = await isolated(t);
  for (const argument of ["help", "--help", "-h"]) {
    const result = await run(process.execPath, [cli, argument], { env, cwd: home });
    assert.equal(result.stdout, help);
  }
  assert.match(settings.help, /setup --data-home <path>/u);
});

test("onboarding prints the list of sections and the first sections only, without creating state", async (t) => {
  const { home, env, flags } = await isolated(t);
  const result = await run(process.execPath, [cli, "onboarding", ...flags], { env, cwd: home });
  const program = launcherFor(settings, await realpath(cli));
  assert.match(result.stdout, /^# Spotultra MCP setup\n/u);
  assert.ok(result.stdout.includes(`\n## ${settings.onboarding.sections_heading}\n`));
  for (const section of sections) {
    assert.ok(result.stdout.includes(`\n- \`${section.name}\`: ${section.description}\n`), section.name);
    assert.equal(result.stdout.includes(`\n# ${section.name}\n`), settings.onboarding.first_sections.includes(section.name), section.name);
  }
  assert.deepEqual(settings.onboarding.first_sections, ["setup", "setup/rules", "setup/windows"]);
  assert.ok(result.stdout.includes(`${program} onboarding --section <name>`));
  assert.ok(result.stdout.includes(`${program} status`));
  assert.ok(!result.stdout.includes("{program}"));
  assert.ok(!result.stdout.includes("microsoft/fabric-core"));
  assert.ok(result.stdout.length * 4 < (await everySection(cli)).length);
  assert.match(settings.help, /run \{program\} onboarding/u);
  assert.match(settings.help, /^ {2}--section <name> {11}onboarding only: print this one section/mu);
  assert.deepEqual(await readdir(home), []);
});

test("onboarding --section prints that section only, and an unknown section names the ones there are", async (t) => {
  const { home, env, flags } = await isolated(t);
  const result = await run(process.execPath, [cli, "onboarding", "--section", "setup/entra-app/directory-lookup", ...flags], { env, cwd: home });
  const program = launcherFor(settings, await realpath(cli));
  assert.ok(result.stdout.startsWith(`Spotultra MCP setup, section setup/entra-app/directory-lookup. Print another section with ${program} onboarding --section <name>; ${program} onboarding lists them all.\n`));
  assert.match(result.stdout, /\n# setup\/entra-app\/directory-lookup\n/u);
  assert.equal((result.stdout.match(/^# setup/gmu) ?? []).length, 1);
  assert.match(result.stdout, /use people lookup \(`users`\) by default/u);
  assert.match(result.stdout, /Reuse configured and granted access without asking again/u);
  assert.match(result.stdout, /Ask only about missing or unresolved Group\/Application lookup/u);
  assert.match(result.stdout, /Before adding a missing permission, explain its purpose and scope and obtain approval for the actual change/u);
  assert.ok(!result.stdout.includes("{program}"));
  const inline = await run(process.execPath, [cli, "onboarding", "--section=setup/entra-app/directory-lookup", ...flags], { env, cwd: home });
  assert.equal(inline.stdout, result.stdout);
  const named = await run(process.execPath, [cli, "onboarding", "setup/entra-app/directory-lookup", ...flags], { env, cwd: home });
  assert.equal(named.stdout, result.stdout);
  const failed = (args) => run(process.execPath, [cli, ...args, ...flags], { env, cwd: home }).then(() => assert.fail(args.join(" ")), (error) => JSON.parse(error.stderr.trim()).error);
  const unknown = await failed(["onboarding", "--section", "setup/nothing"]);
  assert.equal(unknown.code, "setup_section_unknown");
  assert.equal(unknown.message, `The setup guidance has no section named setup/nothing. Its sections are: ${sections.map((section) => section.name).join("; ")}`);
  for (const args of [["status", "--section", "setup"], ["onboarding", "setup", "--section", "setup/rules"], ["onboarding", "--section", "setup", "--section", "setup/rules"], ["onboarding", "--section"]]) {
    const refused = await failed(args);
    assert.equal(refused.code, "cli_argument_invalid", args.join(" "));
  }
  assert.equal((await failed(["status", "--section", "setup"])).message, settings.cli.messages.section_usage.replaceAll("{program}", launcherFor(settings, await realpath(cli))));
  await assert.rejects(run(process.execPath, [cli, "onboarding", "setup", "extra", ...flags], { env, cwd: home }));
  assert.deepEqual(await readdir(home), []);
});

test("runtime messages name the installed launcher and never npx", async (t) => {
  const strings = (value, path) => typeof value === "string" ? [[path, value]]
    : value !== null && typeof value === "object" ? Object.entries(value).flatMap(([key, entry]) => strings(entry, [...path, key])) : [];
  assert.deepEqual(strings(settings, []).filter(([, text]) => text.includes("npx spotultra-mcp")).map(([path]) => path.join(".")), []);
  const { home, env, flags } = await isolated(t);
  const program = launcherFor(settings, await realpath(cli));
  const refused = async (...values) => (await run(process.execPath, [cli, ...values, ...flags], { env, cwd: home }).catch((error) => error)).stderr;
  const unknown = JSON.parse(await refused("nothing")).error.message;
  assert.ok(unknown.includes(`${program} help`), unknown);
  const setup = JSON.parse(await refused("setup")).error.message;
  assert.ok(setup.includes(`${program} setup --data-home <path>`), setup);
  const status = JSON.parse((await run(process.execPath, [cli, "status", ...flags], { env, cwd: home })).stdout);
  assert.ok(status.data.next_step.includes(`${program} setup --data-home <path>`), status.data.next_step);
  for (const text of [unknown, setup, status.data.next_step]) assert.ok(!text.includes("{program}"), text);
  assert.deepEqual(await readdir(home), []);
});

test("every section the setup guidance names is one onboarding --section prints", async () => {
  const whole = await everySection(cli);
  const names = new Set(sections.map((section) => section.name));
  const named = [...whole.matchAll(/`(setup(?:\/[a-z-]+)*)`/gu)].map((match) => match[1]);
  assert.ok(named.length > sections.length);
  assert.deepEqual(named.filter((name) => !names.has(name)), []);
  for (const section of sections) assert.ok(whole.includes(`\n# ${section.name}\n`), section.name);
});

test("an unfinished setup is reported by status, the status tool and layered instructions without changing the startup text", async (t) => {
  const { home, env, flags } = await isolated(t);
  const program = launcherFor(settings, await realpath(cli));
  const status = JSON.parse((await run(process.execPath, [cli, "status", ...flags], { env, cwd: home })).stdout);
  assert.equal(status.onboarding.complete, false);
  assert.deepEqual(status.onboarding.pending, ["data", "sign_in"]);
  assert.equal(status.onboarding.actions.length, 2);
  assert.ok(status.onboarding.actions[0].includes(`${program} setup --data-home <parent-folder>`));
  assert.ok(status.onboarding.actions[1].includes(`${program} onboarding, then print each section from setup/azure-cli on with ${program} onboarding --section <name>`));
  assert.ok(!status.onboarding.actions[1].includes("it prints from section"));
  assert.ok(settings.onboarding.actions.account.includes("{program} onboarding --section setup/sign-in-problems"));
  assert.ok(settings.directory_lookup.messages.not_chosen.includes("{program} onboarding --section setup/entra-app/directory-lookup"));
  assert.deepEqual(status.server, { name: settings.onboarding.server.name, command: settings.onboarding.server.command, args: [await realpath(cli), ...flags] });
  assert.equal(status.install.program, program);
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, ...flags], env, stderr: "pipe" });
  const client = new Client({ name: "stdio-onboarding", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(transport, { timeout: 5000, maxTotalTimeout: 5000 });
  assert.equal(client.getInstructions(), settings.instructions);
  const reported = await client.callTool({ name: settings.tools.status.name, arguments: {} });
  const report = JSON.parse(reported.content[0].text);
  assert.equal(report.operational, false);
  assert.equal(report.restart_required, false);
  assert.deepEqual(report.to_do, [
    { pending: "data", need: settings.onboarding.pending.data, action: status.onboarding.actions[0] },
    { pending: "sign_in", need: settings.onboarding.pending.sign_in, action: status.onboarding.actions[1] },
  ]);
  assert.equal(report.data_state, "not_set_up");
  assert.equal(report.sign_in_option, undefined);
  const first = (await client.callTool({ name: settings.tools.instructions.name, arguments: {} })).content[0].text;
  assert.ok(first.length < 3631);
  assert.match(first, /- `servers`: /u);
  assert.match(first, /- `calling`: /u);
  assert.ok(!first.includes("servers/power-bi"));
  assert.ok(!/setup\//u.test(first));
  const branch = (await client.callTool({ name: settings.tools.instructions.name, arguments: { topic: "servers/power-bi" } })).content[0].text;
  assert.match(branch, /- `servers\/power-bi\/authoring`: /u);
  assert.match(branch, /`servers`\n$/u);
  const leaf = (await client.callTool({ name: settings.tools.instructions.name, arguments: { topic: "servers/power-bi/authoring" } })).content[0].text;
  assert.match(leaf, /ConnectFabric/u);
  assert.ok(!leaf.includes("## Next topics"));
  assert.match(leaf, /## Related topics\n\n- `calling\/writes`: /u);
  const setup = await client.callTool({ name: settings.tools.instructions.name, arguments: { topic: "setup" } });
  assert.equal(setup.isError, true);
  const unknown = await client.callTool({ name: settings.tools.instructions.name, arguments: { topic: "lakehouse-create" } });
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /validation/iu);
  const index = JSON.parse(await readFile(new URL("../config/instructions/index.json", import.meta.url), "utf8"));
  const listed = (await client.listTools()).tools.find((tool) => tool.name === settings.tools.instructions.name);
  assert.deepEqual(listed.inputSchema.properties.topic.enum, index.topics.map((entry) => entry.name));
  const configured = settings.tools.instructions.input_schema.properties.topics;
  assert.deepEqual(listed.inputSchema.properties.topics, configured);
  assert.equal(listed.inputSchema.properties.topics.type, "array");
  assert.equal(listed.inputSchema.properties.topics.items.enum, undefined);
  const pages = async (args) => client.callTool({ name: settings.tools.instructions.name, arguments: args });
  const writes = (await pages({ topic: "calling/writes" })).content[0].text;
  const several = await pages({ topics: ["servers/power-bi/authoring", "servers/power-bi"] });
  assert.notEqual(several.isError, true);
  assert.equal(several.content.length, 1);
  assert.equal(several.content[0].text, `${leaf}\n${branch}`);
  assert.equal((await pages({ topic: "calling/writes", topics: ["servers/power-bi", "calling/writes", "servers/power-bi"] })).content[0].text, `${writes}\n${branch}`);
  assert.equal((await pages({ topics: ["calling/writes"] })).content[0].text, writes);
  const unknownMessage = (topic) => settings.tools.instructions.unknown_topic.replaceAll("{topic}", topic);
  const topLevel = index.topics.map((entry) => entry.name).filter((name) => !name.includes("/"));
  const mixed = await pages({ topics: ["servers/power-bi", "lakehouse-create", "setup"] });
  assert.equal(mixed.isError, true);
  assert.deepEqual(JSON.parse(mixed.content[0].text), { error: { code: "instruction_topic_unknown", message: unknownMessage("lakehouse-create"), details: { topics: topLevel, unknown: ["lakehouse-create", "setup"] } } });
  const single = await pages({ topics: ["lakehouse-create"] });
  assert.equal(single.isError, true);
  assert.deepEqual(JSON.parse(single.content[0].text), { error: { code: "instruction_topic_unknown", message: unknownMessage("lakehouse-create"), details: { topics: topLevel } } });
  const crowded = await pages({ topics: Array.from({ length: configured.maxItems + 1 }, () => "calling/writes") });
  assert.equal(crowded.isError, true);
  assert.equal(crowded.content[0].text, `Input validation error: Invalid arguments for tool ${settings.tools.instructions.name}: data/topics must NOT have more than ${configured.maxItems} items`);
});

test("the status tool reports a restart when setup changed after the server started", async (t) => {
  const { home, flags } = await isolated(t);
  const env = cliEnvironment({ shippedTo: await corpusRepository(t) });
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, ...flags], env, stderr: "pipe" });
  const client = new Client({ name: "stdio-restart", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(transport, { timeout: 5000, maxTotalTimeout: 5000 });
  await run(process.execPath, [cli, "setup", "--data-home", join(home, "chosen"), ...flags], { env, cwd: home });
  const report = JSON.parse((await client.callTool({ name: settings.tools.status.name, arguments: {} })).content[0].text);
  assert.equal(report.data_state, "ready");
  assert.equal(report.restart_required, true);
  assert.equal(report.operational, false);
  assert.deepEqual(report.to_do.map((entry) => entry.pending), ["sign_in", settings.onboarding.restart_step]);
});

test("unknown commands, stray arguments and options name the bad token", async (t) => {
  const { home, env, flags } = await isolated(t);
  for (const [values, token] of [[["frobnicate"], "frobnicate"], [["auth", "status"], "auth status"], [["setup", "extra"], "extra"], [["--bogus"], "--bogus"]]) {
    const failure = await run(process.execPath, [cli, ...values, ...flags], { env, cwd: home }).then(() => assert.fail("expected failure"), (error) => error);
    assert.equal(failure.code, 1);
    const reply = JSON.parse(failure.stderr);
    assert.equal(reply.error.code, "cli_argument_invalid");
    assert.ok(reply.error.message.includes(`'${token}'`));
    assert.ok(reply.error.message.includes("help"));
  }
});

test("status is local, reports data not set up and creates no token or selection files", async (t) => {
  const { home, env, flags } = await isolated(t);
  const result = await run(process.execPath, [cli, "status", ...flags], { env, cwd: home });
  const status = JSON.parse(result.stdout);
  assert.equal(status.data.state, "not_set_up");
  assert.equal(status.data.recorded_in, join(home, settings.storage.data_location_file));
  assert.equal(status.authentication.configured, false);
  assert.equal(status.authentication.account_selected, false);
  assert.deepEqual(await readdir(home), []);
});

test("an unreadable data-location record leaves the product working with one warning", async (t) => {
  const { home, env, flags } = await isolated(t);
  const record = join(home, settings.storage.data_location_file);
  await writeFile(record, "not json{");
  const result = await run(process.execPath, [cli, "status", ...flags], { env, cwd: home });
  assert.equal(JSON.parse(result.stdout).data.state, "record_invalid");
  const warning = JSON.parse(result.stderr.trim());
  assert.equal(warning.warning.code, "data_location_invalid");
  assert.ok(warning.warning.message.includes(record));
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, ...flags], env, stderr: "pipe" });
  const client = new Client({ name: "stdio-corrupt-record", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(transport, { timeout: 5000, maxTotalTimeout: 5000 });
  assert.equal((await client.listTools()).tools.length, 3);
  assert.equal(JSON.parse((await client.callTool({ name: settings.tools.status.name, arguments: {} })).content[0].text).data_state, "record_invalid");
});

test("real stdio client discovers one broker and pages offline server summaries", async (t) => {
  const { client, tool, home } = await clientFor(t);
  assert.equal(Object.hasOwn(settings.gateway_limits, "input_max_bytes"), false);
  const authoring = await client.callTool({ name: tool.name, arguments: { mode: "search", query: "ＰＯＷＥＲ ＢＩ authoring" } }, { toolDefinition: tool });
  assert.deepEqual(JSON.parse(authoring.content[0].text).items.map((entry) => entry.server_id), ["microsoft/powerbi-authoring"]);
  const first = await client.callTool({ name: tool.name, arguments: { mode: "search", limit: 2 } }, { toolDefinition: tool });
  assert.equal(first.isError, false);
  const page = JSON.parse(first.content[0].text);
  assert.equal(page.total, catalog.upstreams.length + Object.values(settings.authored_servers).filter((entry) => !Object.hasOwn(entry, "gateway")).length);
  assert.equal(page.items.length, 2);
  assert.equal(page.next_offset, 2);
  assert.equal(page.items.every((item) => item.source === "shipped"), true);
  assert.equal(page.items.some((item) => "inputSchema" in item), false);
  const next = await client.callTool({ name: tool.name, arguments: { mode: "search", offset: page.next_offset, limit: 2 } }, { toolDefinition: tool });
  assert.notEqual(JSON.parse(next.content[0].text).items[0].server_id, page.items[0].server_id);
  assert.deepEqual(await readdir(home), []);
});

test("stdio rejects oversized pages and missing context before touching an upstream", async (t) => {
  const { client, tool, home } = await clientFor(t);
  const oversized = await client.callTool({ name: tool.name, arguments: { mode: "search", limit: settings.gateway_limits.max_page_size + 1 } }, { toolDefinition: tool });
  assert.equal(oversized.isError, true);
  assert.equal(tool.inputSchema.properties.limit.maximum, settings.gateway_limits.max_page_size);
  assert.match(oversized.content[0].text, /limit/u);
  assert.ok(oversized.content[0].text.includes(String(settings.gateway_limits.max_page_size)), oversized.content[0].text);
  const selected = catalog.upstreams.find((entry) => entry.context.length > 0);
  assert.ok(selected);
  const missing = await client.callTool({ name: tool.name, arguments: { mode: "search", server_id: selected.id } }, { toolDefinition: tool });
  assert.equal(missing.isError, true);
  assert.equal(JSON.parse(missing.content[0].text).error.code, "context_required");
  assert.deepEqual(await readdir(home), []);
});

async function shippedTexts(folder) {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...await shippedTexts(path));
    else if (/\.(json|md)$/u.test(entry.name)) found.push({ path, text: await readFile(path, "utf8") });
  }
  return found;
}

test("every text that says where the status tool shows something names a field the status tool returns", async (t) => {
  const { home, flags } = await isolated(t);
  const env = { ...cliEnvironment({ shippedTo: await corpusRepository(t) }), [settings.environment.client_id]: "22222222-2222-4222-8222-222222222222", [settings.environment.tenant_id]: "33333333-3333-4333-8333-333333333333" };
  await run(process.execPath, [cli, "setup", "--data-home", join(home, "chosen"), ...flags], { env, cwd: home });
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, ...flags], env, stderr: "pipe" });
  const client = new Client({ name: "stdio-status-fields", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(transport, { timeout: 5000, maxTotalTimeout: 5000 });
  const report = JSON.parse((await client.callTool({ name: settings.tools.status.name, arguments: {} })).content[0].text);
  const texts = [...await shippedTexts(fileURLToPath(new URL("../config", import.meta.url))), ...await shippedTexts(fileURLToPath(new URL("../../server-core/config", import.meta.url))), ...await shippedTexts(fileURLToPath(new URL("../../servers/api-operations/config", import.meta.url)))];
  const pointing = /spotultra_status`?[^.;:]{0,60}?\b(?:as|under) `?([a-z][a-z_]*(?:\.[a-z_]+)*)`?/gu;
  const named = texts.flatMap(({ path, text }) => [...text.matchAll(pointing)].map((match) => ({ path, field: match[1] })));
  assert.ok(named.length >= 10, `${named.length} texts name a status field`);
  const held = (field) => field.split(".").reduce((value, key) => value !== null && typeof value === "object" && Object.hasOwn(value, key) ? value[key] : undefined, report) !== undefined;
  assert.deepEqual(named.filter((entry) => !held(entry.field)).map((entry) => `${entry.path}: ${entry.field}`), []);
  assert.equal(report.files_to_send, join(await realpath(join(home, "chosen")), settings.data.directory, settings.data.files_directory));
  assert.ok(named.some((entry) => entry.field === "files_to_send"));
  assert.equal(report.client_id, env[settings.environment.client_id]);
});
