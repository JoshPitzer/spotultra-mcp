import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { dataConfig } from "./config.js";

const settings = dataConfig.system;
const run = promisify(execFile);

export interface System {
  readonly platform: string;
  readonly home: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly realpath: (target: string) => Promise<string>;
  readonly readText: (target: string) => Promise<string>;
  readonly run: (command: string, args: readonly string[]) => Promise<string>;
}

async function boundedText(target: string): Promise<string> {
  if ((await stat(target)).size > settings.file_max_bytes) return "";
  return readFile(target, settings.text_encoding as BufferEncoding);
}

async function command(name: string, args: readonly string[]): Promise<string> {
  const { stdout } = await run(name, [...args], { encoding: settings.text_encoding as BufferEncoding, timeout: settings.command.timeout_ms, maxBuffer: settings.command.max_buffer_bytes, windowsHide: true });
  return stdout;
}

export const localSystem: System = {
  platform: process.platform,
  home: homedir(),
  environment: process.env,
  realpath: (target) => realpath(target),
  readText: boundedText,
  run: command,
};
