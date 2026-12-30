import { fill } from "../configuration/text.js";
import type { RegisteredCli } from "./cli-types.js";
import { dataConfig } from "./config.js";

const config = dataConfig.cli_discovery;

export function cliNotice(cli: RegisteredCli): string {
  const invocation = JSON.stringify({ executable: cli.launcher, args: [config.capabilities_command] });
  return fill(config.notice, { invocation });
}
