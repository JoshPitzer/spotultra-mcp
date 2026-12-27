import { syncFolderRefusal, syncFolderWarning } from "../dist/presentation/sync-notice.js";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import test from "node:test";
import { join } from "node:path";
import { temporary } from "./corpus-fixture.mjs";
import { localSystem } from "../dist/data/system.js";
import { onSystem } from "./support/local-system.mjs";
import { localFolderSuggestion, syncFolderFor } from "../dist/data/sync-folders.js";
import { findSyncFolder, syncFolderAllowed } from "../dist/data/sync-notice.js";

const runtime = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const syncSettings = JSON.parse(await readFile(new URL("../config/data/sync-folders.json", import.meta.url), "utf8"));
const flags = runtime.cli.flags;

const missing = () => Promise.reject(Object.assign(new Error("missing"), { code: "ENOENT" }));

function windows({ home = "C:\\Users\\Person", environment = {}, links = {}, existing = [], registry = "", files = {} } = {}) {
  const present = new Set([home, ...existing].map((path) => path.toLowerCase()));
  return {
    platform: "win32",
    home,
    environment,
    realpath: async (path) => links[path] ?? (present.has(path.toLowerCase()) ? path : missing()),
    readText: async (path) => files[path] ?? missing(),
    run: async () => registry,
  };
}

function mac({ home = "/Users/person", links = {}, files = {} } = {}) {
  return {
    platform: "darwin",
    home,
    environment: {},
    realpath: async (path) => links[path] ?? (path === home ? path : missing()),
    readText: async (path) => files[path] ?? missing(),
    run: missing,
  };
}

test("a data root under the OneDrive environment root is found", async () => {
  const system = windows({ environment: { OneDrive: "C:\\Users\\Person\\OneDrive" } });
  assert.deepEqual(await syncFolderFor("C:\\Users\\Person\\OneDrive\\Documents\\spotultra-data", system), { provider: "OneDrive", sync_root: "C:\\Users\\Person\\OneDrive" });
});

test("a Documents folder redirected into OneDrive is found from the registry account folder", async () => {
  const registry = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\OneDrive\\Accounts\\Personal\r\n    UserFolder    REG_SZ    D:\\Sync\\Personal Cloud\r\n\r\nEnd of search: 1 match(es).\r\n";
  const system = windows({ registry });
  assert.deepEqual(await syncFolderFor("D:\\Sync\\Personal Cloud\\Documents\\spotultra-data", system), { provider: "OneDrive", sync_root: "D:\\Sync\\Personal Cloud" });
});

test("a path reached through a junction into OneDrive is found", async () => {
  const system = windows({ environment: { OneDriveConsumer: "C:\\Users\\Person\\OneDrive" }, links: { "C:\\Users\\Person\\Documents": "C:\\Users\\Person\\OneDrive\\Documents" } });
  assert.deepEqual(await syncFolderFor("C:\\Users\\Person\\Documents\\spotultra-data", system), { provider: "OneDrive", sync_root: "C:\\Users\\Person\\OneDrive" });
});

test("OneDrive for work or school is found from its environment root and from its folder name alone", async () => {
  const root = "C:\\Users\\Person\\OneDrive - Example Org";
  const declared = windows({ environment: { OneDriveCommercial: root } });
  assert.deepEqual(await syncFolderFor(`${root}\\Documents\\spotultra-data`, declared), { provider: "OneDrive", sync_root: root });
  assert.deepEqual(await syncFolderFor(`${root}\\spotultra-data`, windows()), { provider: "OneDrive", sync_root: root });
});

test("Windows paths are compared without regard to case", async () => {
  const system = windows({ environment: { OneDrive: "C:\\Users\\Person\\OneDrive" } });
  assert.equal((await syncFolderFor("c:\\users\\person\\ONEDRIVE\\documents", system))?.provider, "OneDrive");
});

test("a local folder in the user profile is not a sync folder", async () => {
  const system = windows({ environment: { OneDrive: "C:\\Users\\Person\\OneDrive" }, registry: "    UserFolder    REG_SZ    C:\\Users\\Person\\OneDrive\r\n" });
  assert.equal(await syncFolderFor("C:\\Users\\Person\\SpotUltra\\spotultra-data", system), undefined);
  assert.equal(await syncFolderFor("C:\\Users\\Person\\OneDriveArchive\\spotultra-data", system), undefined);
});

test("Dropbox is found from its info file, and Google Drive and iCloud Drive from their folder names", async () => {
  const info = JSON.stringify({ personal: { path: "E:\\Boxes\\Dropbox" } });
  const system = windows({ environment: { LOCALAPPDATA: "C:\\Users\\Person\\AppData\\Local" }, files: { "C:\\Users\\Person\\AppData\\Local\\Dropbox\\info.json": info } });
  assert.deepEqual(await syncFolderFor("E:\\Boxes\\Dropbox\\work", system), { provider: "Dropbox", sync_root: "E:\\Boxes\\Dropbox" });
  assert.deepEqual(await syncFolderFor("G:\\My Drive\\work", windows()), { provider: "Google Drive", sync_root: "G:\\My Drive" });
  assert.deepEqual(await syncFolderFor("C:\\Users\\Person\\iCloudDrive\\work", windows()), { provider: "iCloud Drive", sync_root: "C:\\Users\\Person\\iCloudDrive" });
});

test("macOS cloud storage folders are found after resolving links", async () => {
  const root = "/Users/person/Library/CloudStorage/OneDrive-Personal";
  const system = mac({ links: { "/Users/person/OneDrive": root } });
  assert.deepEqual(await syncFolderFor("/Users/person/OneDrive/Documents/spotultra-data", system), { provider: "OneDrive", sync_root: root });
  assert.deepEqual(await syncFolderFor("/Users/person/Library/CloudStorage/GoogleDrive-person@example.invalid/My Drive", system), { provider: "Google Drive", sync_root: "/Users/person/Library/CloudStorage/GoogleDrive-person@example.invalid" });
  assert.deepEqual(await syncFolderFor("/Users/person/Library/Mobile Documents/com~apple~CloudDocs/data", system), { provider: "iCloud Drive", sync_root: "/Users/person/Library/Mobile Documents" });
  assert.equal(await syncFolderFor("/Users/person/SpotUltra/spotultra-data", system), undefined);
});

test("the suggested local folder is in the home folder unless that is synced too", async () => {
  assert.equal(await localFolderSuggestion(windows()), `C:\\Users\\Person\\${syncSettings.suggested_folder}`);
  assert.equal(await localFolderSuggestion(windows({ environment: { OneDrive: "C:\\Users\\Person" } })), undefined);
});

test("the refusal and the warning are machine-readable and suggest a quoted local path", async () => {
  const system = windows({ home: "C:\\Users\\First Last", environment: { OneDrive: "C:\\Users\\First Last\\OneDrive" } });
  const notice = { data_root: "C:\\Users\\First Last\\OneDrive\\Documents\\spotultra-data", program: "node cli.mjs", flags };
  const finding = await onSystem(system, () => findSyncFolder(notice));
  const suggested = `C:\\Users\\First Last\\${syncSettings.suggested_folder}`;
  assert.deepEqual(finding, { provider: "OneDrive", sync_root: "C:\\Users\\First Last\\OneDrive", data_root: notice.data_root, suggested_data_home: suggested });
  const refusal = syncFolderRefusal(finding, notice, system.platform);
  assert.equal(refusal.code, syncSettings.code);
  assert.deepEqual(refusal.details, { provider: "OneDrive", sync_root: finding.sync_root, data_root: notice.data_root, suggested_data_home: suggested });
  assert.match(refusal.message, new RegExp(`setup --data-home "${suggested.replaceAll("\\", "\\\\")}"`));
  assert.ok(refusal.message.includes(flags.allow_sync_folder));
  const warning = syncFolderWarning(finding, notice, system.platform);
  assert.equal(warning.code, syncSettings.code);
  assert.ok(warning.message.includes(flags.move_data));
  assert.ok(!warning.message.includes("npx"));
  assert.equal(await onSystem(system, () => findSyncFolder({ ...notice, data_root: `${suggested}\\spotultra-data` })), undefined);
});

test("the shipped policy refuses a sync folder unless the user allows it", () => {
  assert.equal(syncFolderAllowed(true), true);
  assert.equal(syncFolderAllowed(false), false);
});

test("the shared local adapter preserves the text byte limit and missing-file fallback", async (t) => {
  const settings = JSON.parse(await readFile(new URL("../config/data/system.json", import.meta.url), "utf8"));
  const root = await temporary(t, "system-text-");
  const target = join(root, "settings.json");
  const text = "x".repeat(settings.file_max_bytes);
  await writeFile(target, text);
  assert.equal(await localSystem.readText(target), text);
  await writeFile(target, `${text}x`);
  assert.equal(await localSystem.readText(target), "");
  await assert.rejects(localSystem.readText(join(root, "missing.json")), { code: "ENOENT" });
});
