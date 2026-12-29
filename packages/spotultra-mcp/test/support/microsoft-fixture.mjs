import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import * as authenticationModule from "@spotultra/authentication";

const identity = { tenant_id: "00000000-0000-4000-8000-0000000000aa", account_id: "tester" };

export const fixedAuthentication = { ...authenticationModule, createAuthentication: () => ({
  status: async () => ({}), context: async () => identity, acquire: async () => "test-token", granted: async () => undefined, optional: async () => ({}),
}) };

export function microsoftHandler(tools, call) {
  return createMcpHandler(() => {
    const server = new Server({ name: "microsoft-fixture", version: "0.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler("tools/list", () => ({ tools }));
    server.setRequestHandler("tools/call", (request) => call(request.params));
    return server;
  }, { keepAliveMs: 0 });
}
