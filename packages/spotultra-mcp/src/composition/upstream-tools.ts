import { callSent, GatewayError, type Gateway } from "@spotultra/gateway-core";
import type { UpstreamToolPort, UpstreamToolReply } from "./authored.js";
import { compositionConfig } from "./config.js";

const states = compositionConfig.upstream_tools as { readonly [state in UpstreamToolReply["state"]]: state };

export function createUpstreamTools(gateway: Pick<Gateway, "execute">): UpstreamToolPort {
  return {
    async call(request, signal) {
      try {
        const reply = await gateway.execute({ server_id: request.server, tool: request.tool, arguments: request.arguments }, signal);
        return { state: states.answered, is_error: reply.isError, content: reply.content };
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        return { state: states.failed, sent: callSent(error), code: error.code, message: error.message, details: error.details ?? {} };
      }
    },
  };
}
