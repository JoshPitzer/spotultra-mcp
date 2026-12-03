import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { cliEnvironment } from "./corpus-fixture.mjs";
import { parseArguments } from "../dist/cli/arguments.js";
import { loadListChoices, loadRuntimeSettings } from "../dist/configuration/load.js";
import { launcherFor } from "../dist/instructions/launcher.js";

const run = promisify(execFile);
const entry = new URL("../dist/cli.mjs", import.meta.url);
const cli = fileURLToPath(entry);
const { root, files, settings } = await loadRuntimeSettings(entry.href);
const choices = await loadListChoices(root, files, settings);
const program = launcherFor(settings, await realpath(cli));
const powershell = await run("pwsh", ["-NoProfile", "-Command", "exit 0"]).then(() => "pwsh", () => undefined);

function parsed(values, cli = settings.cli, allowed = choices) {
  return parseArguments(values, cli, allowed, program);
}

function refusal(values, cli = settings.cli) {
  try {
    parsed(values, cli);
  } catch (error) {
    return error;
  }
  assert.fail(`accepted ${JSON.stringify(values)}`);
}

function commandTaking(name, value) {
  const found = Object.values(settings.cli.commands).find((tokens) => {
    try {
      parsed([...tokens, name, value]);
      return true;
    } catch {
      return false;
    }
  });
  assert.ok(found, `no command takes ${name}`);
  return found;
}

const lists = Object.keys(settings.cli.lists.options).map((key) => {
  const name = settings.cli.options[key];
  const allowed = choices[key];
  return { key, name, allowed, empty: settings.cli.lists.options[key].empty, command: commandTaking(name, allowed[0]) };
});

function selected(list, ...values) {
  return parsed([...list.command, ...values]).configuration[list.key];
}

function forms({ name, allowed }) {
  const all = allowed.join(",");
  return [
    [name, all],
    [name, allowed.join(" ")],
    [name, ...allowed],
    allowed.flatMap((value) => [name, value]),
    [`${name}=${all}`],
    [`${name}=${allowed.join(" ")}`],
    [`${name}=${allowed[0]}`, ...allowed.slice(1)],
    [name, `${allowed[0]}, ${allowed.slice(1).join(" ,")}`],
  ];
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

test("every list option is configured with choices and a command that takes it", () => {
  assert.ok(lists.length > 0);
  for (const list of lists) assert.ok(list.allowed.length > 0, list.name);
});

test("every list option selects the same values from the comma, shim-joined, space-separated, repeated and = forms", () => {
  for (const list of lists) {
    for (const values of forms(list)) assert.deepEqual(selected(list, ...values), list.allowed, JSON.stringify(values));
  }
});

test("no list choice or empty word is a command token, so a following command always ends the list", () => {
  const tokens = new Set(Object.values(settings.cli.commands).flat());
  for (const list of lists) {
    for (const value of [...list.allowed, ...list.empty === undefined ? [] : [list.empty]]) assert.equal(tokens.has(value), false, `${list.name} ${value}`);
  }
});

test("a following argument that is not an allowed value ends the list, so the command after it still runs", () => {
  for (const list of lists) {
    const before = parsed([list.name, list.allowed[0], ...list.command]);
    assert.equal(before.command, parsed(list.command).command);
    assert.deepEqual(before.configuration[list.key], [list.allowed[0]]);
    const invalidFirst = refusal([list.name, "userz", ...list.command]);
    assert.ok(invalidFirst.message.includes(`${list.name} received 'userz'`), invalidFirst.message);
  }
});

test("a list keeps the order given, drops repeats and stops at the next option", () => {
  for (const list of lists) {
    const reversed = [...list.allowed].reverse();
    const reply = parsed([...list.command, list.name, ...reversed, ...reversed, settings.cli.options.tenant_id, "contoso"]);
    assert.deepEqual(reply.configuration[list.key], reversed);
    assert.equal(reply.configuration.tenant_id, "contoso");
  }
});

test("the empty word on its own chooses no value, and mixed with values it is refused", () => {
  for (const list of lists.filter((entry) => entry.empty !== undefined)) {
    assert.deepEqual(selected(list, list.name, list.empty), []);
    assert.deepEqual(selected(list, `${list.name}=${list.empty}`), []);
    const mixed = refusal([...list.command, list.name, `${list.empty},${list.allowed[0]}`]);
    assert.ok(mixed.message.includes(`received '${list.empty},${list.allowed[0]}'`), mixed.message);
  }
});

test("an invalid value is refused with the value received and the values allowed", () => {
  for (const list of lists) {
    const error = refusal([...list.command, list.name, "userz"]);
    assert.equal(error.code, "cli_argument_invalid");
    assert.ok(error.message.includes(`${list.name} received 'userz'`), error.message);
    assert.ok(error.message.includes(list.allowed.join(settings.cli.lists.shown_separator)), error.message);
    if (list.empty !== undefined) assert.ok(error.message.includes(settings.cli.messages.list_empty.replace("{empty}", list.empty)), error.message);
    const repeated = refusal([...list.command, list.name, list.allowed[0], list.name, "everyone"]);
    assert.ok(repeated.message.includes(`received '${list.allowed[0]} everyone'`), repeated.message);
  }
});

test("a list option without a value is refused, help wins, and an unknown command is reported before the list", () => {
  for (const list of lists) {
    for (const values of [[...list.command, list.name], [...list.command, list.name, settings.cli.options.tenant_id, "contoso"]]) {
      assert.equal(refusal(values).message, settings.cli.messages.list_value.replaceAll("{token}", list.name));
    }
    assert.match(refusal([...list.command, `${list.name}=`]).message, /received ''/u);
    assert.equal(parsed([settings.cli.help_flags[0], list.name, "userz"]).command, "help");
    assert.ok(refusal(["bogus", list.name, "userz"]).message.startsWith(settings.cli.messages.unknown_command.split("{token}")[0]));
  }
});

test("which options are lists, their separators and their empty word all come from the cli settings", () => {
  const [list] = lists;
  const plain = { ...settings.cli, lists: { ...settings.cli.lists, options: { [list.key]: {} } } };
  const error = refusal([...list.command, list.name, list.empty ?? "none"], plain);
  assert.ok(error.message.includes(`received '${list.empty ?? "none"}'`), error.message);
  assert.ok(error.message.endsWith(settings.cli.messages.list_invalid.split("}").at(-1)), error.message);
  const semicolons = { ...settings.cli, lists: { ...settings.cli.lists, separator: { source: ";", flags: "u" } } };
  assert.deepEqual(parsed([...list.command, list.name, list.allowed.join(";")], semicolons).configuration[list.key], list.allowed);
  const extended = { ...settings.cli, lists: { ...settings.cli.lists, options: { ...settings.cli.lists.options, resource: {} } } };
  const resources = parsed([...list.command, settings.cli.options.resource, "fabric,powerbi"], extended, { ...choices, resource: ["fabric", "powerbi"] });
  assert.deepEqual(resources.configuration.resource, ["fabric", "powerbi"]);
});

test("the shim-split value of every list option reaches the CLI as one argument and is accepted", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "spotultra-list-options-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const flags = ["--home", home, "--config", join(home, "profile.json")];
  const env = cliEnvironment();
  const outcome = async (command, values) => {
    const result = await run(process.execPath, [cli, ...command, ...flags, ...values], { env, cwd: home }).catch((error) => error);
    const last = result.stderr.trim().split("\n").at(-1);
    return last ? JSON.parse(last) : {};
  };
  for (const list of lists) {
    for (const values of forms(list)) assert.notEqual((await outcome(list.command, values)).error?.code, "cli_argument_invalid", JSON.stringify(values));
    const refused = await outcome(list.command, [list.name, `userz ${list.allowed[0]}`]);
    assert.equal(refused.error.code, "cli_argument_invalid");
    assert.ok(refused.error.message.includes(`received 'userz ${list.allowed[0]}'`));
  }
  assert.deepEqual(await readdir(home), []);
});

test("PowerShell through an npm-style .ps1 shim delivers argv that parses to the values given", { skip: powershell === undefined && "PowerShell is not installed" }, async (t) => {
  for (const list of lists) {
    const all = list.allowed.join(",");
    const lines = [
      `${list.name} ${all}`,
      `${list.name} '${all}'`,
      `'${list.name}=${all}'`,
      `${list.name}=${all}`,
      list.allowed.map((value) => `${list.name} ${value}`).join(" "),
    ];
    const delivered = [];
    for (const line of lines) {
      const argv = await shimmed(t, line);
      delivered.push(argv);
      assert.deepEqual(selected(list, ...argv), list.allowed, `${line} -> ${JSON.stringify(argv)}`);
    }
    assert.deepEqual(delivered[0], [list.name, list.allowed.join(" ")]);
  }
});
