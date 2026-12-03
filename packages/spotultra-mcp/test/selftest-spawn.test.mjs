import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";

const selftestSettings = JSON.parse(await readFile(new URL("../config/onboarding/selftest.json", import.meta.url), "utf8"));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const command = settings.onboarding.server.command;
const failure = { current: undefined };

class ExitsBeforeHandshake {
  constructor() {
    this.closed = false;
  }

  async start() {}

  async send() {
    setImmediate(() => {
      if (failure.current !== undefined) this.onerror?.(failure.current);
      this.close();
    });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }
}

mock.module("@modelcontextprotocol/client/stdio", { namedExports: { StdioClientTransport: ExitsBeforeHandshake } });
const { selftest } = await import("../dist/onboarding/selftest.js");
const { loadConfiguration } = await import("../dist/configuration/load.js");

async function configured(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-selftest-spawn-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configuration = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, {
    home: join(directory, "state"), data_home: join(directory, "spotultra-data"), profile: join(directory, "profile.json"),
  });
  await mkdir(configuration.data_home);
  return configuration;
}

function notFound() {
  const syscall = `spawn ${command}`;
  return Object.assign(new Error(`${syscall} ENOENT`), { code: "ENOENT", errno: "ENOENT", syscall, path: command });
}

test("a command that is not found after the transport started, as cross-spawn reports it on Windows, is named instead of the closed connection", async (t) => {
  const configuration = await configured(t);
  failure.current = notFound();
  const report = await selftest(configuration);
  assert.equal(report.state, selftestSettings.states.fail);
  assert.equal(report.stage, selftestSettings.stages.handshake);
  assert.equal(report.reason, failure.current.message);
  assert.ok(report.next_step.includes(failure.current.message), report.next_step);
});

test("a transport error that is not a failed start leaves the handshake's own reason", async (t) => {
  const configuration = await configured(t);
  failure.current = Object.assign(new Error("write EPIPE"), { code: "EPIPE", syscall: "write" });
  const report = await selftest(configuration);
  assert.equal(report.stage, selftestSettings.stages.handshake);
  assert.doesNotMatch(report.reason, /EPIPE/u);
});

test("a server that closes before the handshake without any transport error keeps the closed-connection reason", async (t) => {
  const configuration = await configured(t);
  failure.current = undefined;
  const report = await selftest(configuration);
  assert.equal(report.stage, selftestSettings.stages.handshake);
  assert.doesNotMatch(report.reason, /ENOENT/u);
});
