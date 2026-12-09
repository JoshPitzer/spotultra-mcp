import { once } from "node:events";
import { createServer } from "node:http";
import { createMcpHandler, type McpServer } from "@modelcontextprotocol/server";
import { GatewayError } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { RuntimeSettings } from "../configuration/types.js";
import { hostingConfig } from "./config.js";
import { createPrivateRequestHandler } from "./private-request.js";
import type { HostWire } from "./private-admission.js";

export type { HostWire } from "./private-admission.js";

const { errors, http } = hostingConfig;

interface Refusal {
  readonly code: string;
  readonly message: string;
}

function failure(error: Refusal): GatewayError {
  return new GatewayError(error.code, error.message);
}

export interface PrivateServerHandle {
  readonly endpoint: string;
  close(): Promise<void>;
}

export async function hostPrivateServer(input: {
  readonly createServer: () => McpServer;
  readonly credential: string;
  readonly settings: RuntimeSettings["authored_host"];
  readonly wire: HostWire;
  readonly ready?: (signal: AbortSignal) => Promise<void>;
  readonly call?: <T>(id: string | undefined, run: () => Promise<T>) => Promise<T>;
}): Promise<PrivateServerHandle> {
  const settings = input.settings;
  const wire = input.wire;
  if (!wire.admitted_hosts.includes(settings.hostname)) {
    throw failure(errors.host_invalid);
  }
  const lifetime = new AbortController();
  const handler = createMcpHandler(input.createServer, { legacy: http.handler.legacy as "stateless", responseMode: http.handler.responseMode as "json", maxSubscriptions: http.handler.maxSubscriptions, keepAliveMs: http.handler.keepAliveMs });
  let endpoint = "";
  const server = createServer(createPrivateRequestHandler(input, {
    signal: lifetime.signal,
    endpoint: () => endpoint,
    settings,
    wire,
    fetch: (request, options) => handler.fetch(request, options),
  }));
  server.requestTimeout = settings.no_time_limit;
  server.headersTimeout = settings.no_time_limit;
  try {
    const listening = once(server, http.events.listening);
    server.listen(0, settings.hostname);
    await listening;
    const address = server.address();
    if (address === null || typeof address === "string") throw failure(errors.host_unavailable);
    endpoint = fill(wire.endpoint, { hostname: settings.hostname, port: String(address.port), path: settings.path });
  } catch (error) {
    lifetime.abort();
    await handler.close();
    server.close();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    endpoint,
    close() {
      closing ??= (async () => {
        lifetime.abort();
        const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.all([stopped, handler.close()]),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(failure(errors.shutdown_timeout)), settings.shutdown_timeout_ms);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      })();
      return closing;
    },
  };
}
