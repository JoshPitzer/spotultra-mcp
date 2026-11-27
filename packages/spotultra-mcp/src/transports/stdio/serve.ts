import { serveStdio, type StdioServerHandle } from "@modelcontextprotocol/server/stdio";
import type { Application } from "../../composition/application.js";
import type { ApplicationConfiguration } from "../../configuration/types.js";
import { spoolFolder } from "../../data/setup.js";
import { createSpool, sweepSpool } from "../../data/spool.js";
import { createGatewayServer, errorResult } from "../../server/create-server.js";
import { serverConfig } from "../../server/config.js";
import { stdioConfig } from "./config.js";
import { SpoolingStdioTransport } from "./transport.js";

export function serveApplication(configuration: ApplicationConfiguration, application: Application): StdioServerHandle {
  const settings = configuration.settings;
  const spool = configuration.data_home === undefined ? undefined : createSpool(spoolFolder(configuration.data_home, settings.data));
  if (spool !== undefined) void sweepSpool(spool.folder, settings.direct_host).catch(() => undefined);
  const handle = serveStdio(() => createGatewayServer(configuration, application.gateway, { instructions: application.instructions, status: application.status }), {
    transport: new SpoolingStdioTransport(process.stdin, process.stdout, spool, settings.stdio.spool),
    maxSubscriptions: settings.stdio.max_subscriptions,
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
