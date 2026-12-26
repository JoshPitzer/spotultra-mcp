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
import { apiOperationsServer } from "@spotultra/server-api-operations";
import { cliEnvironment, corpusRepository } from "./corpus-fixture.mjs";
import { everySection, sections } from "./setup-guidance.mjs";
import { launcherFor } from "../dist/shared/launcher.js";
import { defaultStateHome } from "../dist/configuration/load.js";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const catalog = JSON.parse(await readFile(new URL("../data/microsoft-upstreams.json", import.meta.url), "utf8"));
const servers = catalog.upstreams.filter((upstream) => upstream.used_for !== undefined).map((upstream) => settings.instructions_server.replace("{id}", upstream.id).replace("{used_for}", upstream.used_for)).join(settings.instructions_server_separator);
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
  assert.deepEqual(result.tools.map((tool) => tool.name), [settings.tool.name, settings.authored_servers.query.exposed_as, settings.tools.instructions.name, settings.tools.status.name]);
  assert.equal(result.tools[0].annotations.destructiveHint, true);
  return { client, tool: result.tools[0], search: result.tools[2], home };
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
  assert.match(settings.help, /^ {2}setup {2,}Create spotultra-data /mu);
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
  const record = join(home, settings.storage.data_location_file);
  await writeFile(record, "unreadable");
  const setup = JSON.parse(await refused("setup")).error.message;
  await rm(record);
  assert.ok(setup.includes(`${program} setup --data-home <path>`), setup);
  const status = JSON.parse((await run(process.execPath, [cli, "status", ...flags], { env, cwd: home })).stdout);
  assert.ok(status.data.next_step.includes(`${program} setup to create it`), status.data.next_step);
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
  assert.ok(status.onboarding.actions[0].includes(`Run ${program} setup, which creates`));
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
  assert.equal(client.getInstructions(), settings.instructions.replace("{authored}", settings.instructions_separator + settings.authored_servers.query.instructions).replace("{servers}", servers));
  assert.ok(servers.length > 0);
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
  assert.deepEqual((await client.listTools()).tools.map((entry) => entry.name).sort(), ["spotultra_call", "spotultra_query", "spotultra_search", "spotultra_status"]);
  assert.equal(JSON.parse((await client.callTool({ name: settings.tools.status.name, arguments: {} })).content[0].text).data_state, "record_invalid");
});

test("stdio rejects a call without context before touching an upstream", async (t) => {
  const { client, tool, home } = await clientFor(t);
  const bound = catalog.upstreams.filter((entry) => entry.context.length > 0 && entry.id.endsWith("-item"));
  assert.ok(bound.length >= 1);
  const missing = await client.callTool({ name: tool.name, arguments: { server_id: bound[0].id, tool: "any", arguments: {} } }, { toolDefinition: tool });
  assert.equal(missing.isError, true);
  assert.equal(JSON.parse(missing.content[0].text).error.code, "context_required");
  assert.deepEqual(await readdir(home), []);
});

test("no top-level tool composes schemas at the root of its input schema, which the Claude API refuses", async (t) => {
  const { client } = await clientFor(t);
  for (const { name, inputSchema } of (await client.listTools()).tools) {
    assert.equal(inputSchema.type, "object", name);
    for (const keyword of ["oneOf", "anyOf", "allOf", "not"]) assert.equal(Object.hasOwn(inputSchema, keyword), false, `${name} ${keyword}`);
  }
});

test("the served spotultra_search states dimensions with the schema api-operations publishes for its operations search", async (t) => {
  const { search } = await clientFor(t);
  const configured = settings.tools.instructions.input_schema;
  const owned = apiOperationsServer.searchSchema().properties[apiOperationsServer.search_tool.dimensions_argument];
  const called = JSON.parse(await readFile(new URL("../config/gateway-tool.schema.json", import.meta.url), "utf8"));
  const context = { ...called.properties.context, ...configured.properties.context };
  assert.deepEqual(search.inputSchema, { ...configured, properties: { ...configured.properties, dimensions: owned, context } });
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
  assert.ok(named.length >= 3, `${named.length} texts name a status field`);
  const held = (field) => field.split(".").reduce((value, key) => value !== null && typeof value === "object" && Object.hasOwn(value, key) ? value[key] : undefined, report) !== undefined;
  assert.deepEqual(named.filter((entry) => !held(entry.field)).map((entry) => `${entry.path}: ${entry.field}`), []);
  assert.equal(report.files_to_send, join(await realpath(join(home, "chosen")), settings.data.directory, settings.data.files_directory));
  assert.ok(named.some((entry) => entry.field === "files_to_send"));
  assert.equal(report.client_id, env[settings.environment.client_id]);
  assert.equal(report.tenant_id, env[settings.environment.tenant_id]);
  assert.ok((await client.listTools()).tools.find((entry) => entry.name === settings.tools.status.name).description.includes("`tenant_id`"));
});
