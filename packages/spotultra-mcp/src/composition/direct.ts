import type { McpServer } from "@modelcontextprotocol/server";
import type { RuntimeSettings } from "../configuration/types.js";
import { publishEndpoint, sweepEndpoints, withdrawEndpoint } from "../data/endpoints.js";
import { hostPrivateServer, type HostWire } from "../hosting/private-http.js";

export interface DirectEndpoint {
  readonly endpoint: string;
  readonly file: string;
  close(): Promise<void>;
}

export async function openDirectEndpoint(input: {
  readonly folder: string;
  readonly credential: string;
  readonly settings: RuntimeSettings["direct_host"];
  readonly wire: HostWire;
  readonly createServer: () => McpServer;
  readonly ready: (signal: AbortSignal) => Promise<void>;
}): Promise<DirectEndpoint> {
  const host = await hostPrivateServer({ createServer: input.createServer, credential: input.credential, settings: input.settings, wire: input.wire, ready: input.ready });
  let file: string;
  try {
    await sweepEndpoints(input.folder, input.settings);
    file = await publishEndpoint(input.folder, { endpoint: host.endpoint, key: input.credential, pid: process.pid, started_utc: new Date().toISOString() }, input.settings);
  } catch (error) {
    await host.close();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    endpoint: host.endpoint,
    file,
    close() {
      closing ??= withdrawEndpoint(file).finally(() => host.close());
      return closing;
    },
  };
}
