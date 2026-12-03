import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { cliEnvironment } from "./corpus-fixture.mjs";
import { launcherFor } from "../dist/instructions/launcher.js";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const selftest = JSON.parse(await readFile(new URL("../config/onboarding/selftest.json", import.meta.url), "utf8"));
const command = settings.cli.commands.selftest;
const expected = [settings.tool.name, ...Object.values(settings.tools).map((tool) => tool.name)];

async function isolated(t) {
  const home = await mkdtemp(join(tmpdir(), "spotultra-selftest-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const data = join(home, settings.data.directory);
  await mkdir(data);
  return { home, flags: ["--home", home, "--config", join(home, "profile.json"), "--data-home", data] };
}

async function reply(home, flags, env) {
  const result = await run(process.execPath, [cli, ...command, ...flags], { env, cwd: home }).then((done) => ({ ...done, code: 0 }), (error) => error);
  return { code: result.code, report: JSON.parse(result.stdout) };
}

test("selftest starts the registered command, completes the MCP handshake and lists the gateway's tools", async (t) => {
  const { home, flags } = await isolated(t);
  const { code, report } = await reply(home, flags, cliEnvironment());
  assert.equal(code, 0);
  assert.equal(report.state, selftest.states.pass);
  assert.equal(typeof report.server.name, "string");
  assert.equal(typeof report.server.version, "string");
  assert.equal(typeof report.protocol_version, "string");
  for (const name of expected) assert.ok(report.tools.includes(name), name);
  assert.deepEqual(report.registration, { name: settings.onboarding.server.name, command: settings.onboarding.server.command, args: [await realpath(cli), ...flags] });
  assert.equal(report.next_step, selftest.next.pass);
});

test("selftest fails at the handshake with a clear reason and absolute-launcher next step when the command is not on PATH", async (t) => {
  const { home, flags } = await isolated(t);
  const empty = await mkdtemp(join(tmpdir(), "spotultra-selftest-path-"));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const { code, report } = await reply(home, flags, { ...cliEnvironment(), PATH: empty });
  assert.equal(code, 1);
  assert.equal(report.state, selftest.states.fail);
  assert.equal(report.stage, selftest.stages.handshake);
  assert.match(report.reason, /ENOENT/u);
  const program = launcherFor(settings, await realpath(cli));
  assert.ok(report.next_step.includes(`${program} selftest`), report.next_step);
  assert.ok(report.next_step.includes(`${program} status`), report.next_step);
  assert.doesNotMatch(report.next_step, /npx|\{[a-z_]+\}/u);
});

test("selftest reports the server's stderr when the started command exits before the handshake", { skip: process.platform === "win32" && "uses a POSIX shell script as the node command" }, async (t) => {
  const { home, flags } = await isolated(t);
  const bin = await mkdtemp(join(tmpdir(), "spotultra-selftest-bin-"));
  t.after(() => rm(bin, { recursive: true, force: true }));
  const fake = join(bin, settings.onboarding.server.command);
  await writeFile(fake, "#!/bin/sh\necho 'cannot find module cli.mjs' >&2\nexit 1\n");
  await chmod(fake, 0o755);
  const { code, report } = await reply(home, flags, { ...cliEnvironment(), PATH: [bin, process.env.PATH].join(delimiter) });
  assert.equal(code, 1);
  assert.equal(report.state, selftest.states.fail);
  assert.equal(report.stage, selftest.stages.handshake);
  assert.match(report.stderr, /cannot find module cli\.mjs/u);
});

test("selftest is listed in help and refuses options that apply only to other commands", async (t) => {
  const { home, flags } = await isolated(t);
  assert.match(settings.help, new RegExp(`^ {2}${command.join(" ")} +Check the MCP client registration end to end`, "mu"));
  const refused = await run(process.execPath, [cli, ...command, ...flags, settings.cli.options.directory_lookup, "users"], { env: cliEnvironment(), cwd: home }).catch((error) => error);
  assert.equal(refused.code, 1);
  assert.equal(JSON.parse(refused.stderr.trim().split("\n").at(-1)).error.code, "cli_argument_invalid");
});
