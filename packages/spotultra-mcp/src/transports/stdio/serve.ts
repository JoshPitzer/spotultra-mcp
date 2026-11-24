import { serveStdio, StdioServerTransport, type StdioServerHandle } from "@modelcontextprotocol/server/stdio";
import type { Application } from "../../composition/application.js";
import type { ApplicationConfiguration } from "../../configuration/types.js";
import { createGatewayServer, errorResult } from "../../server/create-server.js";
import { serverConfig } from "../../server/config.js";
import { stdioConfig } from "./config.js";

export function serveApplication(configuration: ApplicationConfiguration, application: Application): StdioServerHandle {
  const handle = serveStdio(() => createGatewayServer(configuration, application.gateway, { instructions: application.instructions, status: application.status }), {
    transport: new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: configuration.settings.stdio.max_buffer_bytes }),
    maxSubscriptions: configuration.settings.stdio.max_subscriptions,
    onerror: () => process.stderr.write(`${JSON.stringify(errorResult(undefined))}${serverConfig.format.line_end}`),
  });
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= Promise.allSettled([handle.close(), application.close()]).then(() => undefined);
    return closing;
  };
  const shutdown = (): void => { void close(); };
  for (const signal of stdioConfig.signals.shutdown) process.once(signal as NodeJS.Signals, shutdown);
  process.stdin.once(stdioConfig.signals.input_end, shutdown);
  return { close };
}
