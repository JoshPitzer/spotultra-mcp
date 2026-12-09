import assert from "node:assert/strict";
import { exec, execFile } from "node:child_process";
import { chmod, copyFile, cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cliEnvironment, temporary } from "./corpus-fixture.mjs";
import { corpusInstallStep } from "../dist/data/corpus.js";
import { dataStatus } from "../dist/presentation/data-status.js";
import { validator } from "../dist/configuration/files.js";
import { launcherFor, quoteArgument } from "../dist/instructions/launcher.js";

const shell = promisify(exec);
const run = promisify(execFile);
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const node = settings.onboarding.server.command;
const withCommand = (command) => ({ ...settings, onboarding: { ...settings.onboarding, server: { ...settings.onboarding.server, command } } });

const cases = [
  ["darwin", "/usr/local/lib/node_modules/spotultra-mcp/dist/cli.mjs", `${node} /usr/local/lib/node_modules/spotultra-mcp/dist/cli.mjs`],
  ["darwin", "/Users/First Last/.npm-global/lib/node_modules/spotultra-mcp/dist/cli.mjs", `${node} '/Users/First Last/.npm-global/lib/node_modules/spotultra-mcp/dist/cli.mjs'`],
  ["darwin", "/Users/Pat O'Neil/lib/cli.mjs", `${node} '/Users/Pat O'\\''Neil/lib/cli.mjs'`],
  ["linux", "/home/first/.local/lib/node_modules/spotultra-mcp/dist/cli.mjs", `${node} /home/first/.local/lib/node_modules/spotultra-mcp/dist/cli.mjs`],
  ["linux", "/home/first last/lib/node_modules/spotultra-mcp/dist/cli.mjs", `${node} '/home/first last/lib/node_modules/spotultra-mcp/dist/cli.mjs'`],
  ["win32", "C:\\Users\\First\\AppData\\Roaming\\npm\\node_modules\\spotultra-mcp\\dist\\cli.mjs", `${node} C:\\Users\\First\\AppData\\Roaming\\npm\\node_modules\\spotultra-mcp\\dist\\cli.mjs`],
  ["win32", "C:\\Users\\First Last\\AppData\\Roaming\\npm\\node_modules\\spotultra-mcp\\dist\\cli.mjs", `${node} "C:\\Users\\First Last\\AppData\\Roaming\\npm\\node_modules\\spotultra-mcp\\dist\\cli.mjs"`],
  ["win32", "C:\\Program Files (x86)\\spotultra-mcp\\dist\\cli.mjs", `${node} "C:\\Program Files (x86)\\spotultra-mcp\\dist\\cli.mjs"`],
];

for (const [platform, entry, expected] of cases) {
  test(`the ${platform} launcher for ${entry} is ${expected}`, () => {
    assert.equal(launcherFor(settings, entry, platform), expected);
  });
}

test("the node command is a bare token: runtime settings refuse one with whitespace or quotes", async () => {
  const valid = validator(JSON.parse(await readFile(new URL("../config/runtime.schema.json", import.meta.url), "utf8")));
  assert.ok(valid(settings), JSON.stringify(valid.errors));
  for (const command of ["/usr/bin/node", "node.exe"]) assert.ok(valid(withCommand(command)), command);
  for (const command of ["C:\\Program Files\\nodejs\\node.exe", "/opt/node js/bin/node", "\"node\"", "'node'", "`node`"]) assert.equal(valid(withCommand(command)), false, command);
});

test("an empty argument is still passed as one argument", () => {
  assert.equal(quoteArgument("", "darwin"), "''");
  assert.equal(quoteArgument("", "win32"), "\"\"");
});

test("platforms without a style of their own use the POSIX style", () => {
  assert.equal(quoteArgument("/a b", "freebsd"), "'/a b'");
});

const source = `${node} -e "process.stdout.write(String(7))"`;
const probeScript = "let input = \"\"; for await (const chunk of process.stdin) input += chunk; process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), input }));\n";

async function probe(t) {
  const folder = join(await temporary(t, "spotultra launcher-"), "First Last's tools");
  await mkdir(folder);
  const script = join(folder, "probe.mjs");
  await writeFile(script, probeScript);
  return script;
}

test("the printed pipe runs in the platform's default shell from a folder with spaces", async (t) => {
  const { stdout } = await shell(`${source} | ${launcherFor(settings, await probe(t))} app check`);
  assert.deepEqual(JSON.parse(stdout), { argv: ["app", "check"], input: "7" });
});

test("the printed pipe runs in PowerShell from a folder with spaces", { skip: process.platform !== "win32" && "PowerShell is the Windows shell" }, async (t) => {
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `${source} | ${launcherFor(settings, await probe(t))} app check`]);
  const reply = JSON.parse(stdout);
  assert.deepEqual({ ...reply, input: reply.input.trim() }, { argv: ["app", "check"], input: "7" });
});

const packageRoot = new URL("../", import.meta.url);
const client = "11111111-1111-4111-8111-111111111111";

async function installedWithSpaces(t) {
  const root = join(await temporary(t, "spotultra launcher-"), "First Last's apps", "spotultra-mcp");
  await mkdir(join(root, "dist"), { recursive: true });
  await copyFile(new URL("dist/cli.mjs", packageRoot), join(root, "dist", "cli.mjs"));
  await copyFile(new URL("package.json", packageRoot), join(root, "package.json"));
  for (const folder of ["config", "data"]) await cp(new URL(folder, packageRoot), join(root, folder), { recursive: true });
  await symlink(fileURLToPath(new URL("../../node_modules", packageRoot)), join(root, "node_modules"), "junction");
  return join(root, "dist", "cli.mjs");
}

async function fakeAzureCli(t, app) {
  const bin = join(await temporary(t, "spotultra fake az-"), "bin");
  await mkdir(bin);
  await writeFile(join(bin, "app.json"), JSON.stringify(app));
  if (process.platform === "win32") await writeFile(join(bin, "az.cmd"), "@type \"%~dp0app.json\"\r\n");
  else {
    await writeFile(join(bin, "az"), "#!/bin/sh\ncat \"$(dirname \"$0\")/app.json\"\n");
    await chmod(join(bin, "az"), 0o755);
  }
  const env = cliEnvironment();
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  return { ...env, [key]: [bin, env[key]].join(delimiter) };
}

test("the app check pipe printed from an install path with spaces runs as printed", async (t) => {
  const installed = await installedWithSpaces(t);
  const printed = JSON.parse((await run(process.execPath, [installed, "app", "check", "--client-id", client], { env: cliEnvironment() })).stdout);
  assert.equal(printed.command, `az ad app show --id ${client} -o json | ${launcherFor(settings, installed)} app check`);
  assert.notEqual(quoteArgument(installed), installed);
  const env = await fakeAzureCli(t, { appId: client });
  const outcome = await shell(printed.command, { env }).catch((error) => error);
  assert.equal(JSON.parse(outcome.stdout).state, "incompatible", outcome.stderr);
});

const spaced = join(fileURLToPath(packageRoot), "First Last's data");
const configuration = { settings, entry_path: "/opt/cli.mjs", data_home: spaced, corpus_repository: settings.corpus.repository };

test("the data home in a printed setup command is quoted for the shell", () => {
  assert.notEqual(quoteArgument(spaced), spaced);
  assert.ok(corpusInstallStep(configuration, "spotultra-mcp").includes(`setup --data-home ${quoteArgument(spaced)} `), corpusInstallStep(configuration, "spotultra-mcp"));
  const status = dataStatus(configuration, { state: "missing", recorded_in: "/opt/record.json", data_root: spaced, source: "record" });
  assert.ok(status.next_step.includes(`setup --data-home ${quoteArgument(spaced)} `), status.next_step);
  assert.ok(status.next_step.includes(`folder ${spaced} no longer exists`), status.next_step);
});

test("a data home without spaces and the placeholder for a missing one print as before", () => {
  const plain = { ...configuration, data_home: "/opt/spotultra" };
  assert.ok(corpusInstallStep(plain, "spotultra-mcp").includes("setup --data-home /opt/spotultra "));
  const unset = { ...configuration, data_home: undefined, corpus_repository: undefined };
  assert.ok(corpusInstallStep(unset, "spotultra-mcp").includes(`setup --data-home ${settings.corpus.messages.placeholder_data_home} `));
});

test("a quoted path reaches the program as one unchanged argument", async () => {
  const { stdout } = await shell(`${node} -e "process.stdout.write(JSON.stringify(process.argv.slice(1)))" ${quoteArgument(spaced)}`);
  assert.deepEqual(JSON.parse(stdout), [spaced]);
});
