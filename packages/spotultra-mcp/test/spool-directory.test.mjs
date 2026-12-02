import assert from "node:assert/strict";
import test from "node:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSpool } from "../dist/data/spool.js";
import { directoryIdentity, openDirectory, spoolDirectory } from "../dist/data/spool-directory.js";

const realPlatform = process.platform;
const why = "spooling would be silently turned off and large values kept in memory; see src/data/spool-directory.ts";

async function dataHome(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "spotultra-spool-directory-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, "spotultra-data");
  await mkdir(data);
  return join(data, "spool", String(process.pid));
}

function asPlatform(t, platform) {
  Object.defineProperty(process, "platform", { value: platform, configurable: true, enumerable: true, writable: false });
  t.after(() => Object.defineProperty(process, "platform", { value: realPlatform, configurable: true, enumerable: true, writable: false }));
}

async function openToOthers(folder) {
  await mkdir(join(folder, ".."), { recursive: true, mode: 0o755 });
  await chmod(join(folder, ".."), 0o755);
}

test("a fresh data home spools on this platform: open() gives a writer and its file is on disk", async (t) => {
  const spool = createSpool(await dataHome(t), 1024);
  const writer = await spool.open();
  assert.notEqual(writer, undefined, `no spool writer on ${process.platform}: ${why}`);
  await writer.write(Buffer.from("x".repeat(64)));
  await writer.end();
  assert.equal((await stat(writer.path)).size, 64);
  assert.equal(await spoolDirectory(spool.folder), true);
  await writer.discard();
});

test("on Windows the spool opens in a data home whose folders and marker do not carry the Unix private modes", async (t) => {
  asPlatform(t, "win32");
  const folder = await dataHome(t);
  await openToOthers(folder);
  assert.equal(await openDirectory(folder), true, why);
  await chmod(folder, 0o755);
  await chmod(`${folder}.identity`, 0o644);
  assert.equal(await spoolDirectory(folder), true, why);
  const writer = await createSpool(folder, 1024).open();
  assert.notEqual(writer, undefined, why);
  await writer.discard();
});

test("on Unix the same folders are refused, as before: the spool is used only when folders are 0700 and the marker 0600", { skip: realPlatform === "win32" && "Unix permission bits do not exist on Windows" }, async (t) => {
  const refusedParent = await dataHome(t);
  await openToOthers(refusedParent);
  assert.equal(await openDirectory(refusedParent), false);
  assert.equal(await createSpool(refusedParent, 1024).open(), undefined);

  const folder = await dataHome(t);
  assert.equal(await openDirectory(folder), true);
  await chmod(`${folder}.identity`, 0o644);
  assert.equal(await spoolDirectory(folder), false);
  await chmod(`${folder}.identity`, 0o600);
  await chmod(folder, 0o755);
  assert.equal(await spoolDirectory(folder), false);
  await chmod(folder, 0o700);
  assert.equal(await spoolDirectory(folder), true);
});

async function elsewhere(t) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "spotultra-elsewhere-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

async function markLink(link) {
  await writeFile(`${link}.identity`, await directoryIdentity(link), { mode: 0o600 });
}

test("on Windows the structure checks still hold: a link or junction in place of the folder or its parent is refused even with a matching marker, and a missing marker or a marker for another folder is refused", async (t) => {
  asPlatform(t, "win32");
  const linked = await dataHome(t);
  await mkdir(join(linked, ".."), { recursive: true });
  await symlink(await elsewhere(t), linked, "junction");
  await markLink(linked);
  assert.equal(await spoolDirectory(linked), false, "a link in place of the spool folder, with a marker that matches it, must be refused by the link check");
  assert.equal(await openDirectory(linked), false);
  assert.equal(await createSpool(linked, 1024).open(), undefined);

  const underLinkedParent = await dataHome(t);
  const target = await elsewhere(t);
  await symlink(target, join(underLinkedParent, ".."), "junction");
  await mkdir(underLinkedParent, { mode: 0o700 });
  await writeFile(`${underLinkedParent}.identity`, await directoryIdentity(underLinkedParent), { mode: 0o600 });
  assert.equal(await spoolDirectory(underLinkedParent), false, "a spool folder whose parent is a link must be refused by the link check");
  assert.equal(await openDirectory(underLinkedParent), false);

  const folder = await dataHome(t);
  assert.equal(await openDirectory(folder), true);
  const marker = `${folder}.identity`;
  const identity = await readFile(marker, "utf8");
  await writeFile(marker, identity.replace(/"\]$/, "0\"]"));
  assert.equal(await spoolDirectory(folder), false);
  await rm(marker);
  assert.equal(await spoolDirectory(folder), false);
  await writeFile(marker, identity);
  assert.equal(await spoolDirectory(folder), true);
  assert.equal(await spoolDirectory(folder, JSON.stringify(["0", "0"])), false);
});
