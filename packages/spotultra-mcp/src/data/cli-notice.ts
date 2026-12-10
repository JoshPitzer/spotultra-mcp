import config from "../../config/data/cli-discovery.json" with { type: "json" };
import { fill } from "../configuration/text.js";
import type { RegisteredCli } from "./cli-types.js";

export function cliNotice(cli: RegisteredCli): string {
  const invocation = JSON.stringify({ executable: cli.launcher, args: [config.capabilities_command] });
  return fill(config.notice, { version: cli.version, capabilities: cli.capability_summary, invocation });
}
