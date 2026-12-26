import { longPathWarning } from "../dist/presentation/long-paths.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { onSystem } from "./support/local-system.mjs";
import { findLongPathRisk, longPathRisk, windowsLongPaths } from "../dist/data/long-paths.js";

const json = async (url) => JSON.parse(await readFile(new URL(url, import.meta.url), "utf8"));
const settings = await json("../config/data/long-paths.json");
const runtime = await json("../config/runtime.json");
import { layoutConfig as layout } from "../../servers/cli/dist/src/layout/config.js";
const replace = await json("../../server-core/config/storage/replace.json");
const flags = runtime.cli.flags;
const guidCharacters = 36;

function windows(registry) {
  return { platform: "win32", home: "C:\\Users\\Person", environment: {}, realpath: async (path) => path, readText: async () => "", run: async () => (registry instanceof Error ? Promise.reject(registry) : registry) };
}

const enabled = "\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\FileSystem\r\n    LongPathsEnabled    REG_DWORD    0x1\r\n";
const disabled = enabled.replace("0x1", "0x0");
const notice = (dataRoot) => ({ data_root: dataRoot, program: "spotultra-mcp", flags });
const risk = (dataRoot, system) => onSystem(system, () => findLongPathRisk(notice(dataRoot)));
const { threshold } = longPathRisk("d".repeat(settings.windows_path_characters), "disabled");
const within = `C:\\${"d".repeat(threshold - 3)}`;
const beyond = `${within}x`;

test("the threshold is derived from the Windows limit, the separator, the deepest path and the margin", () => {
  assert.equal(threshold, settings.windows_path_characters - settings.separator_characters - settings.deepest_relative_characters - settings.margin_characters);
});

test("the configured deepest path covers the CLI server's deepest query answer and its temporary file", () => {
  const prefix = [runtime.data.downloads_directory, "cli"].join(layout.path_separator).length + 1;
  const identity = (name) => (name === layout.kind_field ? Math.max(...layout.project_kinds.map((kind) => kind.length)) : guidCharacters);
  const subject = Math.max(...Object.values(layout.subjects).map((entry) => [...entry.downloads, ...entry.identity.map((name) => "x".repeat(identity(name)))].join(layout.path_separator).length));
  const queries = prefix + subject + 1 + guidCharacters + 1 + layout.queries_folder.length + 1;
  const limits = layout.query_location_limits;
  const temporary = replace.temporary_prefix.length + replace.temporary_bytes * 2 + replace.temporary_suffix.length;
  assert.ok(settings.deepest_relative_characters >= queries + limits.folder_characters + 1 + Math.max(limits.file_characters, temporary));
});

test("no warning is given outside Windows, within the threshold, or when long paths are enabled", async () => {
  assert.equal(await risk(beyond, { ...windows(disabled), platform: "darwin" }), undefined);
  assert.equal(await risk(within, windows(disabled)), undefined);
  assert.equal(await risk(beyond, windows(enabled)), undefined);
  assert.equal(await windowsLongPaths({ ...windows(enabled), platform: "linux" }), undefined);
});

test("a data root beyond the threshold without long paths gets a warning that explains the limit and both options", async () => {
  const finding = await risk(beyond, windows(disabled));
  assert.deepEqual(finding, { data_root: beyond, characters: beyond.length, threshold, state: "disabled" });
  const warning = longPathWarning(finding, notice(beyond));
  assert.equal(warning.code, settings.code);
  assert.equal(warning.windows_long_paths, "disabled");
  for (const part of ["260 characters", `about ${settings.deepest_relative_characters} characters`, beyond, settings.messages.disabled, "C:\\SpotUltra", flags.move_data, "administrator rights"]) assert.ok(warning.message.includes(part), part);
  assert.equal(/no matter what/iu.test(warning.message), false);
});

test("an unreadable setting is reported as unknown rather than as disabled", async () => {
  assert.equal(await windowsLongPaths(windows(new Error("reg failed"))), "unknown");
  const finding = await risk(beyond, windows(new Error("reg failed")));
  assert.equal(finding.state, "unknown");
  assert.ok(longPathWarning(finding, notice(beyond)).message.includes(settings.messages.unknown));
  assert.equal(longPathRisk(beyond, "enabled"), undefined);
});
