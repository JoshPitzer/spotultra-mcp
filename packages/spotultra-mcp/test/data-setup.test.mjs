import assert from "node:assert/strict";
import test from "node:test";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { dataRootFor, serverDataPaths, setupDataDirectory } from "../dist/data/setup.js";

const settings = {
  directory: "spotultra-data",
  user_directory: "user",
  servers_directory: "servers",
  downloads_directory: "downloads",
};

async function fixture(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-data-setup-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, settings.directory);
  const servers = ["api-operations"];
  return { directory, root, servers, setup: (overrides = {}) => setupDataDirectory({ root, settings, servers, ...overrides }) };
}

test("the chosen path receives a spotultra-data directory unless it already is one", () => {
  assert.equal(dataRootFor("/chosen/place", settings), "/chosen/place/spotultra-data");
  assert.equal(dataRootFor("/chosen/spotultra-data", settings), "/chosen/spotultra-data");
});

test("setup provisions user and downloads folders with private permissions", async (t) => {
  const f = await fixture(t);
  const report = await f.setup();
  assert.equal(report.state, "ready");
  assert.equal(report.created, true);
  assert.deepEqual(report.servers, ["api-operations"]);
  const paths = serverDataPaths(f.root, "api-operations", settings);
  assert.equal(report.downloads, paths.downloads);
  assert.equal(paths.downloads, join(f.root, "downloads"));
  for (const path of [f.root, paths.user, paths.downloads]) assert.equal((await lstat(path)).mode & 0o777, 0o700);
  assert.deepEqual((await readdir(f.root)).sort(), ["downloads", "user"]);
});

test("repeated setup preserves user files and downloads", async (t) => {
  const f = await fixture(t);
  await f.setup();
  const paths = serverDataPaths(f.root, "api-operations", settings);
  const bindings = join(paths.user, "credential-bindings.json");
  const evidence = join(paths.downloads, "evidence.json");
  await writeFile(bindings, '{"bindings":{}}\n');
  await writeFile(evidence, '{"status":"succeeded"}\n');
  assert.equal((await f.setup()).created, false);
  assert.equal(await readFile(bindings, "utf8"), '{"bindings":{}}\n');
  assert.equal(await readFile(evidence, "utf8"), '{"status":"succeeded"}\n');
});

test("setup extends namespaces for another server", async (t) => {
  const f = await fixture(t);
  await f.setup();
  const report = await f.setup({ servers: ["other-capability"] });
  assert.deepEqual(report.servers, ["other-capability"]);
  const paths = serverDataPaths(f.root, "other-capability", settings);
  assert.equal((await lstat(paths.user)).isDirectory(), true);
  assert.equal((await lstat(paths.downloads)).isDirectory(), true);
});

test("setup refuses unsafe namespace and layout segments before creating data", async (t) => {
  const f = await fixture(t);
  assert.throws(() => serverDataPaths(f.root, "../outside", settings), { code: "data_namespace_invalid" });
  assert.throws(() => serverDataPaths(f.root, "valid", { ...settings, user_directory: "../outside" }), { code: "data_configuration_invalid" });
  assert.throws(() => serverDataPaths(f.root, "valid", { ...settings, user_directory: settings.downloads_directory }), { code: "data_configuration_invalid" });
  await assert.rejects(f.setup({ servers: ["../outside"] }), { code: "data_namespace_invalid" });
  await assert.rejects(lstat(f.root), { code: "ENOENT" });
});

test("setup rejects symlinked ancestors", async (t) => {
  const f = await fixture(t);
  const alias = join(f.directory, "alias");
  await symlink(f.directory, alias, "dir");
  await assert.rejects(f.setup({ root: join(alias, settings.directory) }), { code: "data_path_unsafe" });
  await unlink(alias);
});

test("a failed setup retries without losing downloads", async (t) => {
  const f = await fixture(t);
  await f.setup();
  const paths = serverDataPaths(f.root, "api-operations", settings);
  const evidence = join(paths.downloads, "evidence.json");
  await writeFile(evidence, '{"preserve":true}');
  await rm(paths.user, { recursive: true });
  const outside = join(f.directory, "outside");
  await mkdir(outside);
  await symlink(outside, paths.user, "dir");
  await assert.rejects(f.setup(), { code: "data_path_unsafe" });
  assert.deepEqual(await readdir(outside), []);
  await unlink(paths.user);
  assert.equal((await f.setup()).state, "ready");
  assert.equal(await readFile(evidence, "utf8"), '{"preserve":true}');
});
