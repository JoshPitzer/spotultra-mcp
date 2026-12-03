import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const realPlatform = process.platform;
const realSystemRoot = process.env.SystemRoot;
const systemRoot = join(tmpdir(), "spotultra-system-root");
const sid = "S-1-5-21-1004336348-1177238915-682003330-1001";
const whoami = join(systemRoot, "System32", "whoami.exe");
const icacls = join(systemRoot, "System32", "icacls.exe");
const runtime = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const settings = runtime.direct_host;
const access = JSON.parse(await readFile(new URL("../config/data/user-access.json", import.meta.url), "utf8"));
const realChildProcess = await import("node:child_process");

let calls = [];
let reply = async () => "";

mock.module("node:child_process", {
  namedExports: {
    ...realChildProcess,
    execFile(command, args, options, callback) {
      calls.push({ command, args });
      reply(command, args).then((stdout) => callback(null, stdout, ""), (error) => callback(error, "", ""));
    },
  },
});

const { publishEndpoint, sweepEndpoints } = await import("../dist/data/endpoints.js");
const { openDirectEndpoint } = await import("../dist/composition/direct.js");
const { McpServer } = await import("@modelcontextprotocol/server");

function asWindows(t, root = systemRoot) {
  Object.defineProperty(process, "platform", { value: "win32", configurable: true, enumerable: true, writable: false });
  if (root === null) delete process.env.SystemRoot;
  else process.env.SystemRoot = root;
  t.after(() => {
    Object.defineProperty(process, "platform", { value: realPlatform, configurable: true, enumerable: true, writable: false });
    if (realSystemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = realSystemRoot;
  });
}

async function endpoints(t) {
  calls = [];
  reply = async (command) => command === whoami ? `"host\\person","${sid}"\r\n` : "";
  const root = await realpath(await mkdtemp(join(tmpdir(), "spotultra-endpoint-access-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "spotultra-data", "endpoints", "cli");
}

function record() {
  return { endpoint: "http://127.0.0.1:1/mcp", key: "a".repeat(64), pid: process.pid, started_utc: new Date(0).toISOString() };
}

async function holding(folder, key) {
  const found = [];
  const walk = async (path) => {
    for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if ((await readFile(child, "utf8")).includes(key)) found.push(child);
    }
  };
  await walk(folder);
  return found;
}

test("on Windows the key is written only inside a folder already limited to the current user, the file is limited to that user, and only then is it moved into place", async (t) => {
  asWindows(t);
  const folder = await endpoints(t);
  const value = record();
  const final = join(folder, `${process.pid}${settings.file_extension}`);
  const seen = [];
  reply = async (command, args) => {
    if (command === whoami) return `"host\\person","${sid}"\r\n`;
    seen.push({ target: args[0], keyHolders: await holding(folder, value.key), finalExists: await stat(final).then(() => true, () => false) });
    return "";
  };
  const path = await publishEndpoint(folder, value, settings);
  assert.equal(path, final);
  assert.deepEqual(calls.map((call) => call.command), [whoami, icacls, icacls]);
  const [, folderCall, fileCall] = calls;
  const staging = folderCall.args[0];
  assert.equal(staging.startsWith(`${final}.`) && staging.endsWith(".pending"), true);
  assert.deepEqual(folderCall.args, [staging, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)(F)`]);
  assert.deepEqual(fileCall.args, [join(staging, `${process.pid}${settings.file_extension}`), "/inheritance:r", "/grant:r", `*${sid}:(F)`]);
  assert.deepEqual(seen[0], { target: staging, keyHolders: [], finalExists: false });
  assert.deepEqual(seen[1], { target: fileCall.args[0], keyHolders: [fileCall.args[0]], finalExists: false });
  assert.deepEqual(await readdir(folder), [`${process.pid}${settings.file_extension}`]);
  assert.deepEqual(JSON.parse(await readFile(final, "utf8")), value);
});

test("on Windows the user's own security identifier is granted, even when the computer or account name looks like a security identifier", async (t) => {
  asWindows(t);
  const folder = await endpoints(t);
  reply = async (command) => command === whoami ? `"S-1-1-0\\S-1-5-32-545","${sid}"\r\n` : "";
  await publishEndpoint(folder, record(), settings);
  assert.deepEqual(calls.slice(1).map((call) => call.args.at(-1)), [`*${sid}:(OI)(CI)(F)`, `*${sid}:(F)`]);
});

for (const [name, failing] of [
  ["the folder cannot be limited", (command, args) => command === icacls && args.at(-1).endsWith(access.access.folder_rights)],
  ["the file cannot be limited", (command, args) => command === icacls && args.at(-1).endsWith(access.access.file_rights)],
  ["the current user cannot be identified", (command) => command === whoami],
]) {
  test(`on Windows, when ${name}, no key file is left anywhere and the write fails with a clear error`, async (t) => {
    asWindows(t);
    const folder = await endpoints(t);
    const value = record();
    reply = async (command, args) => {
      if (failing(command, args)) throw Object.assign(new Error("refused"), { code: 5 });
      return command === whoami ? `"host\\person","${sid}"\r\n` : "";
    };
    await assert.rejects(publishEndpoint(folder, value, settings), { code: access.unprotected.code, message: access.unprotected.message });
    assert.deepEqual(await holding(folder, value.key), []);
    assert.deepEqual(await readdir(folder).catch(() => []), []);
  });
}

test("on Windows, when the key file cannot be limited, the direct endpoint does not open, its listener is closed and no key is on disk", async (t) => {
  asWindows(t);
  const folder = await endpoints(t);
  reply = async (command) => {
    if (command === icacls) throw Object.assign(new Error("refused"), { code: 5 });
    return `"host\\person","${sid}"\r\n`;
  };
  const listen = mock.method(Server.prototype, "listen");
  t.after(() => listen.mock.restore());
  const key = "b".repeat(64);
  await assert.rejects(openDirectEndpoint({
    folder,
    credential: key,
    settings,
    wire: { admitted_hosts: runtime.endpoint_policy.private_hosts, endpoint: runtime.authored_composition.endpoint, authorization_header: runtime.upstream_transport.authorization_header, authorization_prefix: runtime.upstream_transport.authorization_prefix },
    createServer: () => new McpServer({ name: "endpoint-access-test", version: "0.0.0" }),
    ready: async () => undefined,
  }), { code: access.unprotected.code });
  assert.equal(listen.mock.callCount(), 1);
  assert.equal(listen.mock.calls[0].this.listening, false);
  assert.deepEqual(await holding(folder, key), []);
});

test("on Windows, when whoami gives no security identifier, no key file is written", async (t) => {
  asWindows(t);
  const folder = await endpoints(t);
  reply = async () => "";
  await assert.rejects(publishEndpoint(folder, record(), settings), { code: access.unprotected.code });
  assert.deepEqual(calls.map((call) => call.command), [whoami]);
  assert.deepEqual(await readdir(folder).catch(() => []), []);
});

test("on Windows, when the system folder is unknown, no tool runs and no key file is written", async (t) => {
  asWindows(t, null);
  const folder = await endpoints(t);
  await assert.rejects(publishEndpoint(folder, record(), settings), { code: access.unprotected.code });
  assert.deepEqual(calls, []);
  assert.deepEqual(await readdir(folder).catch(() => []), []);
});

test("on Unix the key file is written with owner-only mode and no Windows tool runs", { skip: realPlatform === "win32" }, async (t) => {
  const folder = await endpoints(t);
  const path = await publishEndpoint(folder, record(), settings);
  assert.deepEqual(calls, []);
  assert.equal((await stat(folder)).mode & 0o777, 0o700);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("a staging folder left by an ended process is swept with its contents", async (t) => {
  const folder = await endpoints(t);
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await once(child, "exit");
  const staging = join(folder, `${child.pid}${settings.file_extension}.${crypto.randomUUID()}.pending`);
  await mkdir(staging, { recursive: true });
  await writeFile(join(staging, `${child.pid}${settings.file_extension}`), JSON.stringify(record()));
  await sweepEndpoints(folder, settings);
  assert.deepEqual(await readdir(folder), []);
});
