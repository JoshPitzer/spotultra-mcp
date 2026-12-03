import assert from "node:assert/strict";
import { exec, execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { temporary } from "./corpus-fixture.mjs";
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

test("the node executable is quoted by the same rules as the entry path", () => {
  assert.equal(launcherFor(withCommand("/opt/node js/bin/node"), "/opt/cli.mjs", "darwin"), "'/opt/node js/bin/node' /opt/cli.mjs");
  assert.equal(launcherFor(withCommand("C:\\Program Files\\nodejs\\node.exe"), "C:\\cli.mjs", "win32"), "\"C:\\Program Files\\nodejs\\node.exe\" C:\\cli.mjs");
  assert.equal(launcherFor(withCommand("/usr/bin/node"), "/opt/cli.mjs", "linux"), "/usr/bin/node /opt/cli.mjs");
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
  assert.deepEqual(JSON.parse(stdout), { argv: ["app", "check"], input: "7" });
});
