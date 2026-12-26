import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createApiOperationsServer } from "../../dist/src/server/index.js";

export async function connectApiOperations(t, api, identity) {
  const server = createApiOperationsServer(api);
  const client = new Client(identity);
  t.after(() => Promise.allSettled([client.close(), server.close()]));
  const [request, reply] = InMemoryTransport.createLinkedPair();
  await server.connect(reply);
  await client.connect(request);
  return client;
}

export function decodeToolReply(reply) {
  return reply.structuredContent ?? decodeToolText(reply);
}

export function decodeToolText(reply) {
  return JSON.parse(reply.content[0].text);
}
