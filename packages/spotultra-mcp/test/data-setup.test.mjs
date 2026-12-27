import assert from "node:assert/strict";
import test from "node:test";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { dataRootFor } from "../dist/configuration/data.js";
import { availableDataPaths, setupDataDirectory } from "../dist/data/setup.js";

const settings = {
  directory: "spotultra-data",
  user_directory: "user",
  servers_directory: "servers",
  downloads_directory: "downloads",
  files_directory: "files",
  corpus_directory: "_operations",
  catalog_directory: "catalog",
  runs_directory: "runs",
  endpoints_directory: "endpoints",
  spool_directory: "spool",
  tenant_file: "tenant.json",
  tenant_key: "tenant_id",
};
const messages = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8")).data_messages;

async function fixture(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-data-setup-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, settings.directory);
  const servers = ["api-operations"];
  return { directory, root, servers, setup: (overrides = {}) => setupDataDirectory({ root, source: "--data-home", settings, messages, servers, ...overrides }) };
}

test("the chosen path receives a spotultra-data directory unless it already is one", () => {
  assert.equal(dataRootFor("/chosen/place", settings), join(resolve("/chosen/place"), settings.directory));
  assert.equal(dataRootFor(join("/chosen", settings.directory), settings), resolve("/chosen", settings.directory));
});

test("setup provisions user and downloads folders with private permissions", async (t) => {
  const f = await fixture(t);
  const report = await f.setup();
  assert.equal(report.state, "ready");
  assert.equal(report.created, true);
  assert.deepEqual(report.servers, ["api-operations"]);
  const paths = await availableDataPaths(f.root, "api-operations", settings);
  assert.equal(report.downloads, paths.downloads);
  assert.equal(paths.downloads, join(f.root, "downloads"));
  assert.equal(report.files, paths.files);
  assert.equal(paths.files, join(f.root, "files"));
  assert.equal(paths.catalog, join(f.root, "catalog"));
  assert.equal(paths.runs, join(f.root, "runs", "api-operations"));
  assert.equal(paths.spool, join(f.root, "spool", String(process.pid)));
  if (process.platform !== "win32") for (const path of [f.root, paths.user, paths.downloads, paths.files, paths.catalog, join(f.root, "runs")]) assert.equal((await lstat(path)).mode & 0o777, 0o700);
  assert.deepEqual((await readdir(f.root)).sort(), ["catalog", "downloads", "files", "runs", "user"]);
  assert.deepEqual(await readdir(join(f.root, "runs")), []);
  assert.deepEqual(await readdir(paths.catalog), []);
});

test("repeated setup preserves user files and downloads", async (t) => {
  const f = await fixture(t);
  await f.setup();
  const paths = await availableDataPaths(f.root, "api-operations", settings);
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
  const paths = await availableDataPaths(f.root, "other-capability", settings);
  assert.equal((await lstat(paths.user)).isDirectory(), true);
  assert.equal((await lstat(paths.downloads)).isDirectory(), true);
});

test("setup refuses unsafe namespace and layout segments before creating data", async (t) => {
  const f = await fixture(t);
  await assert.rejects(availableDataPaths(f.root, "../outside", settings), { code: "data_namespace_invalid" });
  await assert.rejects(availableDataPaths(f.root, "valid", { ...settings, user_directory: "../outside" }), { code: "data_configuration_invalid" });
  await assert.rejects(availableDataPaths(f.root, "valid", { ...settings, files_directory: settings.downloads_directory }), /layout is invalid/u);
  await assert.rejects(availableDataPaths(f.root, "valid", { ...settings, files_directory: settings.corpus_directory }), /layout is invalid/u);
  await assert.rejects(availableDataPaths(f.root, "valid", { ...settings, spool_directory: settings.files_directory }), /layout is invalid/u);
  await assert.rejects(availableDataPaths(f.root, "valid", { ...settings, user_directory: settings.downloads_directory }), { code: "data_configuration_invalid" });
  await assert.rejects(availableDataPaths(f.root, "valid", { ...settings, corpus_directory: settings.downloads_directory }), { code: "data_configuration_invalid" });
  await assert.rejects(availableDataPaths(f.root, "valid", { ...settings, corpus_directory: "../_operations" }), { code: "data_configuration_invalid" });
  await assert.rejects(f.setup({ servers: ["../outside"] }), { code: "data_namespace_invalid" });
  await assert.rejects(lstat(f.root), { code: "ENOENT" });
});

test("setup follows symlinked ancestors and reports the real path", async (t) => {
  const f = await fixture(t);
  const alias = join(f.directory, "alias");
  await symlink(f.directory, alias, "dir");
  const report = await f.setup({ root: join(alias, settings.directory) });
  assert.equal(report.data_root, f.root);
  assert.equal(report.downloads, join(f.root, "downloads"));
  assert.equal((await lstat(join(f.root, "downloads"))).isDirectory(), true);
});

test("setup leaves the permissions of existing folders unchanged", async (t) => {
  const f = await fixture(t);
  await mkdir(f.root, { recursive: true });
  const paths = await availableDataPaths(f.root, "api-operations", settings);
  await mkdir(paths.downloads, { recursive: true });
  await mkdir(join(f.root, "user"), { recursive: true });
  for (const path of [f.root, paths.downloads, join(f.root, "user")]) await chmod(path, 0o755);
  const report = await f.setup();
  assert.equal(report.created, false);
  if (process.platform !== "win32") {
    for (const path of [f.root, paths.downloads, join(f.root, "user")]) assert.equal((await lstat(path)).mode & 0o777, 0o755);
    assert.equal((await lstat(paths.user)).mode & 0o777, 0o700);
  }
});

test("a regular file in the location is reported by path", async (t) => {
  const f = await fixture(t);
  const file = join(f.directory, "afile");
  await writeFile(file, "");
  await assert.rejects(f.setup({ root: join(file, settings.directory) }), (error) => error.code === "data_path_not_directory" && error.message.includes(file) && error.message.includes("not a folder") && error.message.includes("--data-home"));
  await assert.rejects(f.setup({ root: join(file, settings.directory), source: "SPOTULTRA_DATA_HOME" }), (error) => error.code === "data_path_not_directory" && error.message.includes("SPOTULTRA_DATA_HOME") && !error.message.includes("--data-home"));
});

test("a dangling symbolic link in the location is reported by its own path and target", async (t) => {
  const f = await fixture(t);
  const link = join(f.directory, "dangling");
  const target = join(f.directory, "nowhere");
  await symlink(target, link);
  await assert.rejects(f.setup({ root: join(link, settings.directory) }), (error) => error.code === "data_path_broken_link" && error.message.includes(`${link}:`) && error.message.includes(target) && !error.message.includes(`${f.directory}:`));
  await assert.rejects(lstat(target), { code: "ENOENT" });
});

test("an unwritable parent is reported with the path and reason", { skip: process.getuid?.() === 0 || (process.platform === "win32" && "chmod cannot make a Windows folder unwritable") }, async (t) => {
  const f = await fixture(t);
  const parent = join(f.directory, "readonly");
  await mkdir(parent);
  await chmod(parent, 0o555);
  const target = join(parent, settings.directory);
  try {
    await assert.rejects(f.setup({ root: target }), (error) => error.code === "data_setup_failed" && error.message.includes(target) && error.message.includes("permission denied"));
  } finally {
    await chmod(parent, 0o755);
  }
});

test("a failed setup retries without losing downloads", async (t) => {
  const f = await fixture(t);
  await f.setup();
  const paths = await availableDataPaths(f.root, "api-operations", settings);
  const evidence = join(paths.downloads, "evidence.json");
  await writeFile(evidence, '{"preserve":true}');
  await rm(paths.user, { recursive: true });
  await writeFile(paths.user, "");
  await assert.rejects(f.setup(), { code: "data_path_not_directory" });
  await rm(paths.user);
  assert.equal((await f.setup()).state, "ready");
  assert.equal(await readFile(evidence, "utf8"), '{"preserve":true}');
});

test("an explicit alias to the data home gives ingress and server storage the canonical directory", async (t) => {
  const { loadConfiguration } = await import("../dist/configuration/load.js");
  const { saveDataLocation } = await import("../dist/configuration/data-location.js");
  const f = await fixture(t);
  const canonical = join(f.directory, "development-data");
  await mkdir(canonical);
  await symlink(canonical, f.root);
  const config = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, { home: join(f.directory, "state"), data_home: f.root });
  assert.equal(config.data_home, canonical);
  const ready = await f.setup();
  await saveDataLocation(config, ready.data_root);
  const reloaded = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, { home: join(f.directory, "state") });
  assert.equal(reloaded.data_home, canonical);
  assert.equal((await availableDataPaths(config.data_home, "api-operations", config.settings.data)).spool, join(canonical, "spool", String(process.pid)));
});

test("tenant JSON uses the private JSON encoding and preserves an identical record", async (t) => {
  const { configurationConfig } = await import("../dist/configuration/config.js");
  const { recordTenant } = await import("../dist/data/tenant.js");
  const root = await mkdtemp(join(tmpdir(), "tenant-encoding-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const policy = configurationConfig.files;
  const original = { decoder_label: policy.decoder_label, text_encoding: policy.text_encoding };
  t.after(() => Object.assign(policy, original));
  Object.assign(policy, { decoder_label: "utf-16le", text_encoding: "utf16le" });
  const data = { tenant_file: "tenant.json", tenant_key: "tenant" };
  const path = join(root, data.tenant_file);
  const record = (id) => recordTenant({ settings: { data } }, root, id);
  await record("first");
  assert.deepEqual(JSON.parse(await readFile(path, "utf16le")), { tenant: "first" });
  const before = await lstat(path, { bigint: true });
  await record("first");
  const after = await lstat(path, { bigint: true });
  assert.deepEqual([after.ino, after.mtimeNs], [before.ino, before.mtimeNs]);
  await record("second");
  assert.deepEqual(JSON.parse(await readFile(path, "utf16le")), { tenant: "second" });
});

test("JSON encoding aliases round-trip and unsupported policies leave storage intact", async (t) => {
  const { configurationConfig } = await import("../dist/configuration/config.js");
  const { readJson, writePrivateJson } = await import("../dist/configuration/json.js");
  const { recordTenant } = await import("../dist/data/tenant.js");
  const root = await mkdtemp(join(tmpdir(), "tenant-alias-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = configurationConfig.files;
  const original = files.decoder_label;
  t.after(() => { files.decoder_label = original; });
  const data = { tenant_file: "tenant.json", tenant_key: "tenant" };
  const path = join(root, data.tenant_file);
  const record = (id) => recordTenant({ settings: { data } }, root, id);
  for (const [alias, encoding] of [["utf-8", "utf8"], ["unicode-1-1-utf-8", "utf8"], ["utf-16le", "utf16le"], ["utf-16", "utf16le"]]) {
    files.decoder_label = alias;
    await record(alias);
    assert.deepEqual(JSON.parse(await readFile(path, encoding)), { tenant: alias });
    assert.deepEqual(await readJson(path), { tenant: alias });
    const before = await lstat(path, { bigint: true });
    await record(alias);
    assert.equal((await lstat(path, { bigint: true })).ino, before.ino);
  }
  const bytes = await readFile(path);
  files.decoder_label = "windows-1252";
  const legacy = join(root, "read-only.json");
  await writeFile(legacy, Buffer.from('{"value":"café"}', "latin1"));
  assert.deepEqual(await readJson(legacy), { value: "café" });
  for (const label of ["windows-1252", "unknown-json-encoding"]) {
    files.decoder_label = label;
    await assert.rejects(record("changed"), { code: "configuration_invalid" });
    await assert.rejects(writePrivateJson(join(root, "absent", "nested.json"), {}), { code: "configuration_invalid" });
    assert.deepEqual(await readFile(path), bytes);
    assert.deepEqual((await readdir(root)).sort(), ["read-only.json", data.tenant_file]);
  }
});
