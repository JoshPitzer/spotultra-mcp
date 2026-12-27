import { execFile } from "node:child_process";
import { join } from "node:path";
import { fill } from "../configuration/text.js";
import { configurationConfig } from "../configuration/config.js";
import type { CorpusSettings } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import { NpmFailure, NpmUnavailable } from "./corpus-errors.js";
import type { CorpusPackage } from "./corpus-types.js";

const { npm: npmSettings } = dataConfig;
const versionPattern = new RegExp(npmSettings.version_pattern.source, npmSettings.version_pattern.flags);
const errorCode = new RegExp(npmSettings.error_code_pattern.source, npmSettings.error_code_pattern.flags);

function npm(settings: CorpusSettings, version: string, args: readonly string[], directory?: string): Promise<string> {
  const [command, ...leading] = settings.npm_command[process.platform] ?? settings.npm_command.default;
  const given = args.map((argument) => fill(argument, { package: settings.package, version }));
  return new Promise((resolve, reject) => {
    execFile(command!, [...leading, ...given, ...npmSettings.common], {
      timeout: settings.timeout_ms,
      maxBuffer: settings.max_buffer_bytes,
      windowsHide: true,
      ...(directory === undefined ? {} : { cwd: directory }),
    }, (error, stdout, stderr) => {
      if (error === null) { resolve(stdout.trim()); return; }
      if ((error as NodeJS.ErrnoException).code === configurationConfig.files.missing_error) { reject(new NpmUnavailable(error.message)); return; }
      const output = String(stderr).trim() || error.message;
      const code = errorCode.exec(output)?.[1];
      if (code === undefined && settings.failure_codes.npm_missing.some((text) => output.includes(text))) { reject(new NpmUnavailable(output)); return; }
      const timedOut = error.killed === true && typeof (error as NodeJS.ErrnoException).code !== "string";
      reject(new NpmFailure(output, code, timedOut));
    });
  });
}

async function resolveVersion(settings: CorpusSettings, requested: string): Promise<string | undefined> {
  if (!versionPattern.test(requested)) return undefined;
  let output: string;
  try { output = await npm(settings, requested, npmSettings.view); }
  catch (error) {
    if (error instanceof NpmFailure && error.code !== undefined && settings.failure_codes.unknown.includes(error.code)) return undefined;
    throw error;
  }
  const versions: readonly unknown[] = output ? [JSON.parse(output)].flat() : [];
  const [version] = versions;
  return versions.length === 1 && typeof version === "string" && versionPattern.test(version) ? version : undefined;
}

export function createNpmCorpusPackage(settings: CorpusSettings): CorpusPackage {
  return {
    resolve: (requested) => resolveVersion(settings, requested),
    async download(version, directory) {
      await npm(settings, version, npmSettings.install, directory);
      return join(directory, npmSettings.installed_directory, settings.package);
    },
  };
}
