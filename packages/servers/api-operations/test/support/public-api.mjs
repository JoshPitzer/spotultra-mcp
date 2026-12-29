import assert from "node:assert/strict";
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

function sendCall(client, name, args) {
  return client.callTool({ name, arguments: args });
}

export function toolCaller(client) {
  return async (name, args) => decodeToolReply(await sendCall(client, name, args));
}

export function acceptedToolCaller(client) {
  return async (name, args) => {
    const result = await sendCall(client, name, args);
    assert.ok(!result.isError, result.content[0]?.text);
    return decodeToolReply(result);
  };
}

export function decodeToolReply(reply) {
  return reply.structuredContent ?? decodeToolText(reply);
}

export function decodeToolText(reply) {
  return JSON.parse(reply.content[0].text);
}
