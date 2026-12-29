import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { temporary } from "../corpus-fixture.mjs";

const entry = new URL("../../dist/cli.mjs", import.meta.url).href;

function locations(directory) {
  return { home: join(directory, "state"), profile: join(directory, "profile.json") };
}

export async function configurationIn(t, prefix, loadConfiguration) {
  return loadConfiguration(entry, locations(await temporary(t, prefix)));
}

export async function configurationWithData(t, prefix, loadConfiguration, { create = true, ...options } = {}) {
  const directory = await temporary(t, prefix);
  const configuration = await loadConfiguration(entry, { ...locations(directory), data_home: join(directory, "spotultra-data"), ...options });
  if (create) await mkdir(configuration.data_home);
  return { directory, configuration };
}

export async function ownAppConfiguration(t, prefix, loadConfiguration, profile) {
  const home = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, "profile.json");
  if (profile) await writeFile(path, JSON.stringify(profile));
  return loadConfiguration(entry, { home, profile: path, auth_mode: "own-app" });
}
