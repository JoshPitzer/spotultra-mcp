import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { defaultStateHome } from "../dist/configuration/load.js";
import { launcherFor } from "../dist/instructions/launcher.js";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));

test("help names the installed program and this platform's default state home, and no npx", async () => {
  const { stdout } = await execute(process.execPath, [cli, "--help"]);
  assert.doesNotMatch(stdout, /npx/u);
  assert.ok(stdout.includes(`run ${launcherFor(settings, cli)} onboarding`));
  assert.ok(stdout.includes(`Default here: ${defaultStateHome(settings) ?? settings.cli.messages.state_home_unavailable}.`));
});

test("the missing-git hint has a platform entry for macOS and Windows and a default", () => {
  assert.ok(settings.corpus.messages.git_unavailable.includes("{git_install}"));
  for (const key of ["darwin", "win32", "default"]) assert.ok(settings.corpus.git_install[key]);
});
