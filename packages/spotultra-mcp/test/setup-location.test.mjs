import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cliEnvironment, corpusRepository, temporary } from "./corpus-fixture.mjs";
import { onSystem } from "./support/local-system.mjs";
import { setupLocation } from "../dist/data/setup-location.js";

const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const sync = JSON.parse(await readFile(new URL("../config/data/sync-folders.json", import.meta.url), "utf8"));
const option = settings.cli.options.data_home;
const configuration = { settings, data_location_invalid: false, data_location_path: "/state/data-location.json" };
const missing = () => Promise.reject(Object.assign(new Error("missing"), { code: "ENOENT" }));

function run(args, env, cwd) {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { env, cwd }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, reply: stdout ? JSON.parse(stdout) : undefined, error: stderr ? JSON.parse(stderr).error : undefined }));
  });
}

async function place(t, shipped = true) {
  const directory = await temporary(t, "spotultra-location-");
  const home = join(directory, "home");
  await mkdir(home);
  const env = cliEnvironment({ ...(shipped ? { shippedTo: await corpusRepository(t) } : {}), extra: { HOME: home, USERPROFILE: home } });
  return { directory, home, env, root: join(home, sync.suggested_folder, settings.data.directory), state: ["--home", join(directory, "state")] };
}

test("setup without a folder creates it in the home folder, and later launches and setups keep it", async (t) => {
  const { directory, env, root, state } = await place(t);
  const first = await run(["setup", ...state], env, directory);
  assert.equal(first.code, 0, JSON.stringify(first));
  assert.equal(first.reply.data_root, root);
  assert.equal(first.reply.source, settings.data_messages.default_source);
  assert.equal(first.reply.created, true);
  const status = await run(["status", ...state], env, directory);
  assert.equal(status.reply.data.state, "ready");
  assert.equal(status.reply.data.data_root, root);
  assert.ok(!status.reply.server.args.includes(option));
  const again = await run(["setup", ...state], env, directory);
  assert.equal(again.code, 0, JSON.stringify(again));
  assert.equal(again.reply.data_root, root);
  assert.equal(again.reply.source, settings.data_messages.recorded_source);
});

test("setup without a folder leaves an installation in the place it was given", async (t) => {
  const { directory, home, env, state } = await place(t);
  const given = join(directory, "given");
  await run(["setup", option, given, ...state], env, directory);
  const again = await run(["setup", ...state], env, directory);
  assert.equal(again.reply.data_root, join(given, settings.data.directory));
  assert.deepEqual(await readdir(home), []);
  const moving = await run(["setup", ...state, settings.cli.flags.move_data], env, directory);
  assert.equal(moving.error.code, "data_home_required");
  assert.ok(moving.error.message.includes(settings.data_messages.location_reasons.no_target), moving.error.message);
});

test("setup asks for a folder instead of using the default when the recorded location cannot be read", async (t) => {
  const { directory, home, env, state } = await place(t, false);
  const record = join(directory, "state", settings.storage.data_location_file);
  await mkdir(join(directory, "state"));
  await writeFile(record, "unreadable");
  const refused = await run(["setup", ...state], env, directory);
  assert.equal(refused.error.code, "data_home_required");
  assert.ok(refused.error.message.includes(record), refused.error.message);
  assert.deepEqual(await readdir(home), []);
});

test("a file in the way of the default folder says which option chooses another", async (t) => {
  const { directory, home, env, state } = await place(t, false);
  await writeFile(join(home, sync.suggested_folder), "a file");
  const refused = await run(["setup", ...state], env, directory);
  assert.equal(refused.error.code, "data_path_not_directory");
  assert.ok(refused.error.message.includes(option), refused.error.message);
});

test("a home folder that a cloud service syncs has no default", async () => {
  const home = "C:\\Users\\Person";
  const synced = { platform: "win32", home, environment: { OneDrive: home }, realpath: async (path) => path === home ? path : missing(), readText: missing, run: async () => "" };
  await onSystem(synced, () => assert.rejects(setupLocation(configuration, "none", "node cli.mjs"), (error) => {
    assert.equal(error.code, "data_home_required");
    assert.ok(error.message.includes(settings.data_messages.location_reasons.home_synced) && error.message.includes(`node cli.mjs setup ${option} <path>`), error.message);
    return true;
  }));
});
