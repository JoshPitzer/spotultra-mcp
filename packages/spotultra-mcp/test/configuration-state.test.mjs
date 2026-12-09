import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as loader from "../dist/configuration/load.js";
import * as location from "../dist/configuration/data-location.js";
import * as profile from "../dist/configuration/profile.js";
import { temporary } from "./corpus-fixture.mjs";

const tenant = "abcdefab-1234-4234-8234-abcdefabcdef";
const nextTenant = "bbbbbbbb-1234-4234-8234-bbbbbbbbbbbb";
const client = "cccccccc-1234-4234-8234-cccccccccccc";
const entry = new URL("../dist/cli.mjs", import.meta.url).href;
const packageRoot = fileURLToPath(new URL("../", import.meta.url));

async function fixture(t) {
  const root = await temporary(t, "configuration-state-");
  return {
    root,
    package_root: packageRoot,
    profile_path: join(root, "nested", "profile.json"),
    data_location_path: join(root, "state", "data-location.json"),
    settings: { profile_max_bytes: 65536 },
    authentication: { tenant_id: tenant, client_id: client, mode: "own-app" },
  };
}

async function saved(configuration) {
  return JSON.parse(await readFile(configuration.profile_path, "utf8"));
}

test("loader keeps the named state operations as compatibility exports", () => {
  for (const name of ["saveTenant", "saveAuthenticationProfile"]) assert.equal(loader[name], profile[name]);
  for (const name of ["recordedDataRoot", "saveDataLocation"]) assert.equal(loader[name], location[name]);
});

test("profile writes create private files and reread current state before tenant changes", async (t) => {
  const configuration = await fixture(t);
  await profile.saveAuthenticationProfile(configuration);
  if (process.platform !== "win32") {
    assert.equal((await stat(configuration.profile_path)).mode & 0o777, 0o600);
    assert.equal((await stat(join(configuration.root, "nested"))).mode & 0o777, 0o700);
  }
  await writeFile(configuration.profile_path, JSON.stringify({ authentication: configuration.authentication, corpus_root: "/retained" }));
  assert.deepEqual(await profile.saveTenant(configuration, tenant.toUpperCase()), {});
  assert.deepEqual(await saved(configuration), { authentication: { ...configuration.authentication, tenant_id: tenant.toUpperCase() }, corpus_root: "/retained" });
  assert.deepEqual(await profile.saveTenant(configuration, nextTenant), { previous_tenant_id: tenant.toUpperCase(), removed_client_id: client });
  assert.deepEqual(await saved(configuration), { authentication: { tenant_id: nextTenant, mode: "own-app" }, corpus_root: "/retained" });
});

test("profile mutations reject invalid current and resulting profiles without changing bytes", async (t) => {
  const configuration = await fixture(t);
  await profile.saveAuthenticationProfile(configuration);
  const original = await readFile(configuration.profile_path);
  await assert.rejects(profile.saveTenant(configuration, "invalid"), { code: "configuration_invalid" });
  await assert.rejects(profile.saveAuthenticationProfile({ ...configuration, authentication: { client_id: "invalid" } }), { code: "configuration_invalid" });
  assert.deepEqual(await readFile(configuration.profile_path), original);
  for (const bytes of ['{"unknown":true}', '{"authentication":{"client_id":"invalid"}}', '{']) {
    await writeFile(configuration.profile_path, bytes);
    await assert.rejects(profile.saveAuthenticationProfile(configuration), { code: "configuration_invalid" });
    await assert.rejects(profile.saveTenant(configuration, tenant), { code: "configuration_invalid" });
    assert.equal(await readFile(configuration.profile_path, "utf8"), bytes);
  }
  await writeFile(configuration.profile_path, original);
  await assert.rejects(profile.saveTenant({ ...configuration, settings: { profile_max_bytes: 1 } }, tenant), { code: "configuration_too_large" });
  assert.deepEqual(await readFile(configuration.profile_path), original);
});

test("configuration resolves explicit profile paths and validates the profile on read", async (t) => {
  const configuration = await fixture(t);
  const options = { home: configuration.root, profile: relative(process.cwd(), join(configuration.root, "profile.json")) };
  const loaded = await loader.loadConfiguration(entry, options);
  assert.equal(loaded.profile_path, resolve(options.profile));
  assert.equal(loaded.profile_explicit, true);
  assert.deepEqual(loaded.profile, {});
  await writeFile(loaded.profile_path, '{"unknown":true}');
  await assert.rejects(loader.loadConfiguration(entry, options), { code: "configuration_invalid" });
});

test("data-location records preserve missing, invalid and absolute-root handling with private writes", async (t) => {
  const configuration = await fixture(t);
  const path = configuration.data_location_path;
  assert.deepEqual(await location.recordedDataHome(path, 65536), { invalid: false });
  assert.equal(await location.recordedDataRoot(configuration), undefined);
  await location.saveDataLocation(configuration, configuration.root);
  assert.equal(await loader.recordedDataRoot(configuration), configuration.root);
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(await location.recordedDataHome(path, 1), { invalid: true });
  for (const bytes of ['{"data_root":"relative"}', '{}', '{']) {
    await writeFile(path, bytes);
    assert.deepEqual(await location.recordedDataHome(path, 65536), { invalid: true });
    assert.equal(await location.recordedDataRoot(configuration), undefined);
  }
});
