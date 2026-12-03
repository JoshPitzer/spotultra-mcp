import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { cliEnvironment } from "./corpus-fixture.mjs";
import { parseArguments } from "../dist/cli/arguments.js";
import { lookupKinds, permissionApis } from "../dist/configuration/permissions.js";
import { launcherFor } from "../dist/instructions/launcher.js";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const permissions = JSON.parse(await readFile(new URL("../config/setup/permissions.json", import.meta.url), "utf8"));
const kinds = Object.keys(lookupKinds(permissionApis(permissions), settings.directory_lookup.permissions));
const choices = { directory_lookup: kinds };
const option = settings.cli.options.directory_lookup;
const empty = settings.cli.lists.options.directory_lookup.empty;
const login = settings.cli.commands.login;
const program = launcherFor(settings, await realpath(cli));
const powershell = await run("pwsh", ["-NoProfile", "-Command", "exit 0"]).then(() => "pwsh", () => undefined);

function parsed(values, cli = settings.cli) {
  return parseArguments(values, cli, choices, program);
}

function lookup(...values) {
  return parsed([...login, ...values]).configuration.directory_lookup;
}

function refusal(values, cli = settings.cli) {
  try {
    parsed(values, cli);
  } catch (error) {
    return error;
  }
  assert.fail(`accepted ${JSON.stringify(values)}`);
}

async function shimmed(t, line) {
  const folder = await mkdtemp(join(tmpdir(), "spotultra-shim-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const printer = join(folder, "argv.mjs");
  const shim = join(folder, "shim.ps1");
  await writeFile(printer, "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
  await writeFile(shim, `& "${process.execPath}" "${printer}" $args\nexit $LASTEXITCODE\n`);
  const { stdout } = await run(powershell, ["-NoProfile", "-Command", `& '${shim}' ${line}`]);
  return JSON.parse(stdout);
}

test("the comma, the shim's space-joined, the space-separated, the repeated and the = forms select the same kinds", () => {
  const all = kinds.join(",");
  for (const values of [
    [option, all],
    [option, kinds.join(" ")],
    [option, ...kinds],
    kinds.flatMap((kind) => [option, kind]),
    [`${option}=${all}`],
    [`${option}=${kinds.join(" ")}`],
    [`${option}=${kinds[0]}`, ...kinds.slice(1)],
    [option, `${kinds[0]}, ${kinds.slice(1).join(" ,")}`],
  ]) assert.deepEqual(lookup(...values), kinds, JSON.stringify(values));
});

test("a list option takes values up to the next option, keeps the order given and drops repeats", () => {
  const reply = parsed([...login, option, kinds[1], kinds[0], kinds[1], settings.cli.options.tenant_id, "contoso"]);
  assert.deepEqual(reply.configuration.directory_lookup, [kinds[1], kinds[0]]);
  assert.equal(reply.configuration.tenant_id, "contoso");
  assert.equal(reply.command, "login");
});

test("the empty word on its own chooses no kind, and mixed with kinds it is refused", () => {
  assert.deepEqual(lookup(option, empty), []);
  assert.deepEqual(lookup(`${option}=${empty}`), []);
  assert.match(refusal([...login, option, `${empty},${kinds[0]}`]).message, new RegExp(`received '${empty},${kinds[0]}'`, "u"));
});

test("an unknown kind is refused with the value received and the kinds allowed by the setup permissions", () => {
  const error = refusal([...login, option, "userz"]);
  assert.equal(error.code, "cli_argument_invalid");
  assert.ok(error.message.includes(`${option} received 'userz'`), error.message);
  assert.ok(error.message.includes(kinds.join(settings.cli.lists.shown_separator)), error.message);
  assert.ok(error.message.includes(empty), error.message);
  const repeated = refusal([...login, option, kinds[0], option, "everyone"]);
  assert.ok(repeated.message.includes(`received '${kinds[0]} everyone'`), repeated.message);
  const swallowed = refusal([option, kinds[0], ...login]);
  assert.ok(swallowed.message.includes(`received '${[kinds[0], ...login].join(" ")}'`), swallowed.message);
});

test("a list option without a value is refused, and help still wins over a list", () => {
  for (const values of [[...login, option], [...login, option, settings.cli.options.tenant_id, "contoso"]]) {
    assert.equal(refusal(values).message, settings.cli.messages.list_value.replaceAll("{token}", option));
  }
  assert.match(refusal([...login, `${option}=`]).message, /received ''/u);
  assert.equal(parsed([settings.cli.help_flags[0], option, "userz"]).command, "help");
});

test("which options are lists, their separators and their empty word all come from the cli settings", () => {
  const plain = { ...settings.cli, lists: { ...settings.cli.lists, options: { directory_lookup: {} } } };
  const error = refusal([...login, option, empty], plain);
  assert.ok(error.message.includes(`received '${empty}'`), error.message);
  assert.equal(error.message.includes(settings.cli.messages.list_empty.replace("{empty}", empty)), false);
  const semicolons = { ...settings.cli, lists: { ...settings.cli.lists, separator: { source: ";", flags: "u" } } };
  assert.deepEqual(parsed([...login, option, kinds.join(";")], semicolons).configuration.directory_lookup, kinds);
  const listed = { ...settings.cli, lists: { ...settings.cli.lists, options: { ...settings.cli.lists.options, resource: {} } } };
  const resources = parseArguments([...login, settings.cli.options.resource, "fabric,powerbi"], listed, { ...choices, resource: ["fabric", "powerbi"] }, program);
  assert.deepEqual(resources.configuration.resource, ["fabric", "powerbi"]);
});

test("the shim-split value reaches the CLI as one argument and is accepted by auth login", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "spotultra-list-options-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const flags = ["--home", home, "--config", join(home, "profile.json")];
  const env = cliEnvironment();
  const outcome = async (...values) => JSON.parse((await run(process.execPath, [cli, ...login, ...flags, ...values], { env, cwd: home }).catch((error) => error)).stderr.trim().split("\n").at(-1));
  for (const values of [[option, kinds.join(" ")], [`${option}=${kinds.join(" ")}`], [option, ...kinds], kinds.flatMap((kind) => [option, kind])]) {
    assert.notEqual((await outcome(...values)).error.code, "cli_argument_invalid", JSON.stringify(values));
  }
  const refused = await outcome(option, "userz groups");
  assert.equal(refused.error.code, "cli_argument_invalid");
  assert.ok(refused.error.message.includes("received 'userz groups'"));
  assert.deepEqual(await readdir(home), []);
});

test("PowerShell through an npm-style .ps1 shim delivers argv that parses to the kinds given", { skip: powershell === undefined && "PowerShell is not installed" }, async (t) => {
  const all = kinds.join(",");
  const forms = [
    `${option} ${all}`,
    `${option} '${all}'`,
    `'${option}=${all}'`,
    `${option}=${all}`,
    kinds.map((kind) => `${option} ${kind}`).join(" "),
  ];
  const delivered = [];
  for (const form of forms) {
    const argv = await shimmed(t, form);
    delivered.push(argv);
    assert.deepEqual(parseArguments([...login, ...argv], settings.cli, choices, program).configuration.directory_lookup, kinds, `${form} -> ${JSON.stringify(argv)}`);
  }
  assert.deepEqual(delivered[0], [option, kinds.join(" ")]);
});
