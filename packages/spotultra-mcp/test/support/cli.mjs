import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { cliEnvironment, temporary } from "../corpus-fixture.mjs";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../../config/runtime.json", import.meta.url), "utf8"));

export async function runCli(args, env, cwd) {
  try {
    const { stdout } = await execute(process.execPath, [cli, ...args], { env, cwd, timeout: 60000 });
    return { code: 0, reply: JSON.parse(stdout) };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, reply: error.stdout ? JSON.parse(error.stdout) : undefined, stderr: error.stderr };
  }
}

export async function placeIn(t, prefix, profile) {
  const directory = await temporary(t, prefix);
  const config = join(directory, "profile.json");
  if (profile !== undefined) await writeFile(config, JSON.stringify(profile));
  return { directory, config, flags: ["--home", join(directory, "state"), "--config", config], parent: join(directory, "Documents"), data: join(directory, "Documents", settings.data.directory) };
}

export async function isolatedHome(t, prefix) {
  const home = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(home, { recursive: true, force: true }));
  return { home, env: cliEnvironment(), flags: ["--home", home, "--config", join(home, "profile.json")] };
}

export async function connectCli(t, { name, args, env, timeout }) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, ...args], env, stderr: "pipe" });
  const client = new Client({ name, version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(transport, timeout === undefined ? undefined : { timeout, maxTotalTimeout: timeout });
  return client;
}
