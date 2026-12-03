import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cliEnvironment, corpusRepository, gitSkip as skip, temporary } from "./corpus-fixture.mjs";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const relocation = JSON.parse(await readFile(new URL("../config/data/relocation.json", import.meta.url), "utf8"));
const sync = JSON.parse(await readFile(new URL("../config/data/sync-folders.json", import.meta.url), "utf8"));
const { flags } = settings.cli;
const layout = settings.data;
const syncSkip = skip || (["darwin", "win32"].includes(process.platform) ? false : "sync folders are detected on macOS and Windows");
const exists = (path) => stat(path).then(() => true, () => false);

async function run(args, env, cwd) {
  try {
    const { stdout } = await execute(process.execPath, [cli, ...args], { env, cwd, timeout: 60000 });
    return { code: 0, reply: JSON.parse(stdout) };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, reply: error.stdout ? JSON.parse(error.stdout) : undefined, error: error.stderr ? JSON.parse(error.stderr).error : undefined };
  }
}

async function installed(t) {
  const repository = await corpusRepository(t);
  const directory = await temporary(t, "spotultra-relocation-");
  const env = cliEnvironment({ shippedTo: repository, extra: { HOME: join(directory, "home") } });
  await mkdir(join(directory, "home"), { recursive: true });
  const state = ["--home", join(directory, "state")];
  const setup = (parent, ...extra) => run(["setup", "--data-home", parent, ...state, ...extra], env, directory);
  const first = await setup(join(directory, "first"));
  assert.equal(first.code, 0, JSON.stringify(first));
  return { repository, directory, env, state, setup, old: first.reply.data_root };
}

async function addUserContent(root) {
  await writeFile(join(root, layout.catalog_directory, "model.json"), "{}");
  await writeFile(join(root, layout.files_directory, "upload.csv"), "a,b\n");
}

test("setup refuses a new location while the recorded one holds user files, and changes nothing", { skip }, async (t) => {
  const f = await installed(t);
  await addUserContent(f.old);
  const target = join(f.directory, "second");
  const { code, error } = await f.setup(target);
  assert.equal(code, 1);
  assert.equal(error.code, relocation.refusals.choice_required.code);
  assert.ok(error.message.includes(flags.move_data) && error.message.includes(flags.leave_old_data));
  assert.ok(error.message.includes(`${layout.catalog_directory}, ${layout.files_directory}`));
  assert.equal(await exists(target), false);
  assert.ok(await exists(join(f.old, layout.catalog_directory, "model.json")));
  const status = await run(["status", ...f.state], f.env, f.directory);
  assert.equal(status.reply.data.data_root, f.old);
});

test("setup with --move-data moves user files and the corpus without downloading it again", { skip }, async (t) => {
  const f = await installed(t);
  await addUserContent(f.old);
  await writeFile(join(f.old, layout.tenant_file), JSON.stringify({ [layout.tenant_key]: "00000000-0000-4000-8000-000000000001" }));
  await rm(f.repository, { recursive: true, force: true });
  const { code, reply } = await f.setup(join(f.directory, "second"), flags.move_data);
  assert.equal(code, 0, JSON.stringify(reply));
  const moved = reply.data_root;
  assert.deepEqual({ state: reply.moved.state, from: reply.moved.from, to: reply.moved.to, method: reply.moved.method, old_folder: reply.moved.old_folder }, { state: "moved", from: f.old, to: moved, method: "renamed", old_folder: "removed" });
  assert.equal(await exists(f.old), false);
  assert.equal(await readFile(join(moved, layout.catalog_directory, "model.json"), "utf8"), "{}");
  assert.equal(await readFile(join(moved, layout.files_directory, "upload.csv"), "utf8"), "a,b\n");
  assert.ok(await exists(join(moved, layout.tenant_file)));
  assert.notEqual(reply.corpus.state, "installed");
  assert.equal(reply.setup_complete, true);
  assert.equal(reply.previous_data_root, undefined);
  const status = await run(["status", ...f.state], f.env, f.directory);
  assert.equal(status.reply.data.data_root, moved);
});

test("setup with --leave-old-data starts a new folder and reports what the old one still holds", { skip }, async (t) => {
  const f = await installed(t);
  await addUserContent(f.old);
  const { code, reply } = await f.setup(join(f.directory, "second"), flags.leave_old_data);
  assert.equal(code, 0, JSON.stringify(reply));
  assert.deepEqual({ ...reply.previous_data_root, next_step: undefined }, { path: f.old, user_content: [layout.catalog_directory, layout.files_directory], safe_to_delete: false, next_step: undefined });
  assert.ok(await exists(join(f.old, layout.catalog_directory, "model.json")));
});

test("a recorded folder with no user files is left in place and reported safe to delete", { skip }, async (t) => {
  const f = await installed(t);
  const { code, reply } = await f.setup(join(f.directory, "second"));
  assert.equal(code, 0, JSON.stringify(reply));
  assert.equal(reply.previous_data_root.path, f.old);
  assert.deepEqual(reply.previous_data_root.user_content, []);
  assert.equal(reply.previous_data_root.safe_to_delete, true);
  assert.ok(await exists(join(f.old, layout.corpus_directory)));
});

test("--move-data refuses a target that already holds files and an unrecorded source", { skip }, async (t) => {
  const f = await installed(t);
  const target = join(f.directory, "second", layout.directory);
  await mkdir(target, { recursive: true });
  await writeFile(join(target, "notes.txt"), "kept");
  const busy = await f.setup(target, flags.move_data);
  assert.equal(busy.error.code, relocation.refusals.target_not_empty.code);
  assert.ok(await exists(join(f.old, layout.corpus_directory)));
  assert.deepEqual(await readdir(target), ["notes.txt"]);
  const fresh = await temporary(t, "spotultra-relocation-fresh-");
  const unrecorded = await run(["setup", "--data-home", join(fresh, "data"), "--home", join(fresh, "state"), flags.move_data], f.env, fresh);
  assert.equal(unrecorded.error.code, relocation.refusals.not_recorded.code);
  const nested = await f.setup(join(f.old, "inner"), flags.move_data);
  assert.equal(nested.error.code, relocation.refusals.nested.code);
});

test("--move-data and --leave-old-data together, or outside setup, are argument errors", async (t) => {
  const directory = await temporary(t, "spotultra-relocation-arguments-");
  const env = cliEnvironment();
  const both = await run(["setup", "--data-home", directory, "--home", join(directory, "state"), flags.move_data, flags.leave_old_data], env, directory);
  assert.equal(both.error.code, "cli_argument_invalid");
  const status = await run(["status", "--home", join(directory, "state"), flags.allow_sync_folder], env, directory);
  assert.equal(status.error.code, "cli_argument_invalid");
});

test("setup refuses a cloud-synced folder unless allowed, and status keeps warning about it", { skip: syncSkip }, async (t) => {
  const repository = await corpusRepository(t);
  const directory = await temporary(t, "spotultra-sync-");
  const home = join(directory, "home");
  const synced = join(home, "Library", "CloudStorage", "OneDrive-Personal", "Documents");
  const env = cliEnvironment({ shippedTo: repository, extra: { HOME: home, USERPROFILE: home, OneDrive: join(home, "OneDrive") } });
  await mkdir(synced, { recursive: true });
  await mkdir(join(home, "OneDrive", "Documents"), { recursive: true });
  const parent = process.platform === "darwin" ? synced : join(home, "OneDrive", "Documents");
  const state = ["--home", join(directory, "state")];
  const refused = await run(["setup", "--data-home", parent, ...state], env, directory);
  assert.equal(refused.code, 1);
  assert.equal(refused.error.code, sync.code);
  assert.equal(refused.error.details.provider, "OneDrive");
  assert.equal(refused.error.details.suggested_data_home, join(home, sync.suggested_folder));
  assert.deepEqual(await readdir(parent), []);
  const allowed = await run(["setup", "--data-home", parent, ...state, flags.allow_sync_folder], env, directory);
  assert.equal(allowed.code, 0, JSON.stringify(allowed));
  assert.equal(allowed.reply.warnings[0].code, sync.code);
  const status = await run(["status", ...state], env, directory);
  assert.equal(status.reply.data.warnings[0].code, sync.code);
  assert.equal(status.reply.data.warnings[0].data_root, allowed.reply.data_root);
  const local = await run(["setup", "--data-home", join(home, sync.suggested_folder), ...state, flags.move_data], env, directory);
  assert.equal(local.code, 0, JSON.stringify(local));
  assert.equal(local.reply.warnings, undefined);
  const after = await run(["status", ...state], env, directory);
  assert.equal(after.reply.data.warnings, undefined);
});
