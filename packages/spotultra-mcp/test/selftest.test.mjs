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

async function isolated(t, extra = {}) {
  const home = await mkdtemp(join(tmpdir(), "spotultra-selftest-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const data = join(home, settings.data.directory);
  await mkdir(data);
  const names = settings.environment;
  const profile = join(home, "profile.json");
  const env = cliEnvironment({ extra: { [names.home]: home, [names.profile]: profile, [names.data_home]: data, ...extra } });
  const locations = [settings.cli.options.home, home, settings.cli.options.profile, profile, settings.cli.options.data_home, await realpath(data)];
  return { home, env, locations };
}

async function outcome(home, env, values = []) {
  const result = await run(process.execPath, [cli, ...values], { env, cwd: home }).then((done) => ({ ...done, code: 0 }), (error) => error);
  return { code: result.code, stderr: result.stderr, report: result.stdout ? JSON.parse(result.stdout) : undefined };
}

test("selftest starts exactly the registration status reports, completes the MCP handshake and lists the gateway's tools", async (t) => {
  const { home, env, locations } = await isolated(t);
  const { code, report } = await outcome(home, env, command);
  assert.equal(code, 0);
  assert.equal(report.state, selftest.states.pass);
  assert.equal(typeof report.server.name, "string");
  assert.equal(typeof report.server.version, "string");
  assert.equal(typeof report.protocol_version, "string");
  for (const name of expected) assert.ok(report.tools.includes(name), name);
  const status = await outcome(home, env, settings.cli.commands.status);
  assert.deepEqual(report.registration, status.report.server);
  assert.deepEqual(report.registration, { name: settings.onboarding.server.name, command: settings.onboarding.server.command, args: [await realpath(cli), ...locations] });
  assert.equal(report.next_step, selftest.next.pass);
});

test("selftest reports the same registration as status when an option changes it", async (t) => {
  const { home, env } = await isolated(t);
  const corpus = join(home, "corpus");
  await mkdir(corpus);
  const option = [settings.cli.options.corpus_root, corpus];
  const status = await outcome(home, env, [...settings.cli.commands.status, ...option]);
  const { report } = await outcome(home, env, [...command, ...option]);
  assert.deepEqual(report.registration, status.report.server);
  assert.ok(report.registration.args.includes(corpus));
});

test("the registration carries the state home, profile and data home chosen in the shell, so a client without those variables uses the same state", async (t) => {
  const { home, env } = await isolated(t);
  const { report } = await outcome(home, env, command);
  const chosen = (await outcome(home, env, settings.cli.commands.status)).report;
  const [entry, ...args] = report.registration.args;
  const client = JSON.parse((await run(process.execPath, [entry, ...args, ...settings.cli.commands.status], { env: cliEnvironment(), cwd: home })).stdout);
  assert.equal(client.data.data_root, chosen.data.data_root);
  assert.deepEqual(client.server, chosen.server);
  const plain = cliEnvironment({ extra: { [settings.environment.data_home]: join(home, settings.data.directory) } });
  const recorded = await outcome(home, { ...plain, [settings.environment.home]: home }, settings.cli.commands.status);
  assert.deepEqual(recorded.report.server.args.slice(1, 3), [settings.cli.options.home, home]);
  assert.equal(recorded.report.server.args.includes(settings.cli.options.profile), false);
});

test("a blank SPOTULTRA_CONFIG is treated as unset, like a blank SPOTULTRA_HOME", async (t) => {
  const { home, env } = await isolated(t, { [settings.environment.profile]: "" });
  const { report } = await outcome(home, env, settings.cli.commands.status);
  assert.equal(report.server.args.includes(settings.cli.options.profile), false);
  assert.deepEqual(report.server.args.slice(1, 3), [settings.cli.options.home, home]);
});

test("selftest fails at the handshake with a clear reason and absolute-launcher next step when the command is not on PATH", async (t) => {
  const empty = await mkdtemp(join(tmpdir(), "spotultra-selftest-path-"));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const { home, env } = await isolated(t, { PATH: empty });
  const { code, report } = await outcome(home, env, command);
  assert.equal(code, 1);
  assert.equal(report.state, selftest.states.fail);
  assert.equal(report.stage, selftest.stages.handshake);
  assert.match(report.reason, /ENOENT/u);
  const program = launcherFor(settings, await realpath(cli));
  assert.ok(report.next_step.includes(`${program} selftest`), report.next_step);
  assert.ok(report.next_step.includes(`${program} status`), report.next_step);
  assert.doesNotMatch(report.next_step, /npx|\{[a-z_]+\}/u);
});

test("selftest passes the server's own stderr through when the started command exits before the handshake", { skip: process.platform === "win32" && "uses a POSIX shell script as the node command" }, async (t) => {
  const bin = await mkdtemp(join(tmpdir(), "spotultra-selftest-bin-"));
  t.after(() => rm(bin, { recursive: true, force: true }));
  const fake = join(bin, settings.onboarding.server.command);
  await writeFile(fake, "#!/bin/sh\necho 'cannot find module cli.mjs' >&2\nexit 1\n");
  await chmod(fake, 0o755);
  const { home, env } = await isolated(t, { PATH: [bin, process.env.PATH].join(delimiter) });
  const { code, stderr, report } = await outcome(home, env, command);
  assert.equal(code, 1);
  assert.equal(report.state, selftest.states.fail);
  assert.equal(report.stage, selftest.stages.handshake);
  assert.match(stderr, /cannot find module cli\.mjs/u);
});

test("selftest is listed in help and refuses options that apply only to other commands", async (t) => {
  const { home, env } = await isolated(t);
  assert.match(settings.help, new RegExp(`^ {2}${command.join(" ")} +Check the MCP client registration end to end`, "mu"));
  const refused = await outcome(home, env, [...command, settings.cli.options.directory_lookup, "users"]);
  assert.equal(refused.code, 1);
  assert.equal(JSON.parse(refused.stderr.trim().split("\n").at(-1)).error.code, "cli_argument_invalid");
});
