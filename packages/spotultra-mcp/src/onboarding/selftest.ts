import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, type StdioServerParameters } from "@modelcontextprotocol/client/stdio";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, CliSettings, ConfigurationOptions, ValueOption } from "../configuration/types.js";
import { programFor } from "../instructions/pages.js";
import { selftestConfig } from "./config.js";
import { serverEntry, type ServerEntry } from "./state.js";

const { stages, states } = selftestConfig;

export interface SelftestReport extends JsonObject {
  readonly state: string;
}

class StageFailure extends Error {
  constructor(readonly stage: string, message: string) {
    super(message);
  }
}

function forwardedArguments(options: ConfigurationOptions, cli: CliSettings, present: readonly string[]): readonly string[] {
  return (Object.entries(options) as [ValueOption, unknown][])
    .filter((entry): entry is [ValueOption, string] => typeof entry[1] === "string" && !present.includes(cli.options[entry[0]]))
    .flatMap(([option, value]) => [cli.options[option], value]);
}

export function selftestRegistration(configuration: ApplicationConfiguration, options: ConfigurationOptions): ServerEntry {
  const entry = serverEntry(configuration);
  return { ...entry, args: [...entry.args, ...forwardedArguments(options, configuration.settings.cli, entry.args)] };
}

function expectedTools(configuration: ApplicationConfiguration): readonly string[] {
  return [configuration.settings.tool.name, ...Object.values(configuration.settings.tools).map((tool) => tool.name)];
}

async function stage<T>(name: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new StageFailure(name, error instanceof Error ? error.message : String(error));
  }
}

export async function selftest(configuration: ApplicationConfiguration, options: ConfigurationOptions): Promise<SelftestReport> {
  const registration = selftestRegistration(configuration, options);
  const transport = new StdioClientTransport({ command: registration.command, args: registration.args, stderr: selftestConfig.stderr as NonNullable<StdioServerParameters["stderr"]> });
  const stderr: string[] = [];
  transport.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk.toString()));
  const client = new Client(selftestConfig.client);
  const timeout = { timeout: selftestConfig.timeout_ms, maxTotalTimeout: selftestConfig.timeout_ms };
  try {
    await stage(stages.handshake, () => client.connect(transport, timeout));
    const { tools } = await stage(stages.list_tools, () => client.listTools(undefined, timeout));
    const names = tools.map((tool) => tool.name);
    const missing = expectedTools(configuration).filter((name) => !names.includes(name));
    if (missing.length > 0) throw new StageFailure(stages.tools, fill(selftestConfig.missing_tools, { tools: missing.join(configuration.settings.cli.lists.shown_separator) }));
    const server = client.getServerVersion();
    return {
      state: states.pass,
      server: { name: server?.name ?? null, version: server?.version ?? null },
      protocol_version: client.getNegotiatedProtocolVersion() ?? null,
      tools: names,
      registration,
      next_step: selftestConfig.next.pass,
    };
  } catch (error) {
    if (!(error instanceof StageFailure)) throw error;
    return {
      state: states.fail,
      stage: error.stage,
      reason: error.message,
      registration,
      stderr: stderr.join("").slice(-selftestConfig.stderr_max_chars),
      next_step: fill(selftestConfig.next.fail, { stage: error.stage, reason: error.message, program: programFor(configuration), command: registration.command }),
    };
  } finally {
    await client.close();
  }
}
