import { gatewayMessageProcessor } from "../../server/process-message.js";
import type { McpServer } from "@modelcontextprotocol/server";
import { serveStdio, type StdioServerHandle } from "@modelcontextprotocol/server/stdio";
import type { Application } from "../../composition/application.js";
import type { ApplicationConfiguration } from "../../configuration/types.js";
import { sweepSpool } from "../../data/spool-directory.js";
import type { Spool } from "../../data/spool.js";
import { createGatewayServer, type CallServices } from "../../server/create-server.js";
import { errorResult } from "../../presentation/error-result.js";
import { presentationConfig } from "../../presentation/config.js";
import { stdioConfig } from "./config.js";
import { SpoolingStdioTransport } from "./transport.js";

export function callServices(spool: Spool | undefined): { readonly call?: CallServices } {
  if (spool === undefined) return {};
  return { call: {
    prepared: (signal) => spool.prepared(signal),
    async ended() {
      const scope = spool.current();
      if (scope !== undefined) await spool.settle(scope);
    },
  } };
}

export function identifyClient(server: McpServer, application: Pick<Application, "identify">): McpServer {
  const initialized = server.server.oninitialized;
  server.server.oninitialized = () => {
    application.identify(server.server.getClientVersion()?.name);
    initialized?.();
  };
  return server;
}

export function serveApplication(configuration: ApplicationConfiguration, application: Application): StdioServerHandle {
  const settings = configuration.settings;
  const spool = application.spool;
  if (spool !== undefined) void sweepSpool(spool.folder).catch(() => undefined);
  const handle = serveStdio(() => {
    const server = createGatewayServer(configuration, application.gateway, {
      instructions: application.instructions,
      dimensions_schema: application.dimensions_schema,
      compactSearch: application.compactSearch,
      exposed_tools: application.exposed_tools,
      status: application.status,
      ...callServices(spool),
    });
    return identifyClient(server, application);
  }, {
    transport: new SpoolingStdioTransport(process.stdin, process.stdout, spool, settings.stdio.spool, gatewayMessageProcessor(spool, settings.tool.name)),
    maxSubscriptions: settings.stdio.max_subscriptions,
    onerror: () => process.stderr.write(`${JSON.stringify(errorResult(undefined))}${presentationConfig.format.line_end}`),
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
