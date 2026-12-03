import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { programFor } from "../instructions/pages.js";
import { selftestConfig } from "./config.js";
import { serverEntry, serverRegistration } from "./state.js";

const { stages, states } = selftestConfig;
const spawnSyscall = new RegExp(selftestConfig.spawn_syscall.source, selftestConfig.spawn_syscall.flags);

export interface SelftestReport extends JsonObject {
  readonly state: string;
}

class StageFailure extends Error {
  constructor(readonly stage: string, message: string) {
    super(message);
  }
}

function inheritedEnvironment(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function expectedTools(configuration: ApplicationConfiguration): readonly string[] {
  return [configuration.settings.tool.name, ...Object.values(configuration.settings.tools).map((tool) => tool.name)];
}

function spawnFailure(error: Error): boolean {
  const { syscall } = error as NodeJS.ErrnoException;
  return typeof syscall === "string" && spawnSyscall.test(syscall);
}

async function stage<T>(name: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new StageFailure(name, error instanceof Error ? error.message : String(error));
  }
}

export async function selftest(configuration: ApplicationConfiguration): Promise<SelftestReport> {
  const registration = serverRegistration(configuration);
  const transport = new StdioClientTransport({ command: registration.command, args: [...registration.args], env: inheritedEnvironment() });
  const client = new Client(selftestConfig.client);
  const timeout = { timeout: selftestConfig.timeout_ms, maxTotalTimeout: selftestConfig.timeout_ms };
  let notStarted: Error | undefined;
  client.onerror = (error) => {
    if (notStarted === undefined && spawnFailure(error)) notStarted = error;
  };
  try {
    await stage(stages.handshake, () => client.connect(transport, timeout).catch((error: unknown) => {
      throw notStarted ?? error;
    }));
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
      registration: serverEntry(configuration),
      next_step: selftestConfig.next.pass,
    };
  } catch (error) {
    if (!(error instanceof StageFailure)) throw error;
    return {
      state: states.fail,
      stage: error.stage,
      reason: error.message,
      registration: serverEntry(configuration),
      next_step: fill(selftestConfig.next.fail, { stage: error.stage, reason: error.message, program: programFor(configuration), command: registration.command }),
    };
  } finally {
    await client.close();
  }
}
