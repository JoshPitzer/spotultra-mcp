import config from "../../config/data/cli-discovery.json" with { type: "json" };
import { fill } from "../configuration/text.js";
import type { RegisteredCli } from "../data/cli-discovery.js";

export function cliNotice(cli: RegisteredCli): string {
  return fill(config.notice, { version: cli.version, capabilities: cli.capability_summary });
}

export function cliGuidance(cli: RegisteredCli) {
  return {
    name: config.topic,
    description: config.topic_description,
    route: fill(config.starter_route, { capabilities: cli.capability_summary, topic: config.topic }),
    text: fill(config.details, { invocation: JSON.stringify({ executable: cli.launcher, args: [config.capabilities_command] }) }),
  };
}
