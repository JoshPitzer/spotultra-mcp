#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { parseArguments } from "./arguments.js";
import { cliConfig } from "./config.js";
import { configurationWarning, configuredCommand, runtimeCommand } from "./commands.js";
import { fill } from "../configuration/text.js";
import { launcherFor } from "../shared/launcher.js";
import { loadConfiguration, loadListChoices, loadRuntimeSettings } from "../configuration/load.js";
import { errorResult } from "../presentation/error-result.js";
import { presentationConfig } from "../presentation/config.js";
import { serveCommand } from "./serve-command.js";

const { line_end: lineEnd } = presentationConfig.format;

let loginCommand = false;
try {
  const runtime = await loadRuntimeSettings(import.meta.url);
  const { root, files, settings } = runtime;
  const program = launcherFor(settings, fileURLToPath(import.meta.url));
  const arguments_ = parseArguments(process.argv.slice(cliConfig.launch.first_argument_index), settings.cli, await loadListChoices(root, files, settings), program);
  loginCommand = arguments_.command === "login";
  let result = await runtimeCommand(import.meta.url, runtime, arguments_, program);
  if (result === undefined) {
    const configuration = await loadConfiguration(import.meta.url, arguments_.configuration);
    const warning = configurationWarning(configuration, arguments_);
    if (warning !== undefined) process.stderr.write(warning);
    if (arguments_.command === "serve") {
      await serveCommand(configuration, () => loadConfiguration(import.meta.url, arguments_.configuration), () => {
        if (process.stdin.isTTY) process.stderr.write(`${fill(settings.cli.messages.waiting, { program })}${lineEnd}`);
      });
    } else result = await configuredCommand(configuration, arguments_, program);
  }
  if (result !== undefined) {
    process.stdout.write(result.output);
    if (result.exitCode !== undefined) process.exitCode = result.exitCode;
  }
} catch (error) {
  process.stderr.write(`${JSON.stringify(errorResult(error))}${lineEnd}`);
  process.exitCode = 1;
  if (loginCommand) process.exit(1);
}
