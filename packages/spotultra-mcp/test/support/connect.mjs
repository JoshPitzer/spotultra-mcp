import { InMemoryTransport } from "@modelcontextprotocol/client";

export async function connectInMemory(t, client, server, { timeout, closing = [] } = {}) {
  t.after(async () => { await Promise.allSettled([client, server, ...closing].map((entry) => entry.close())); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport, timeout === undefined ? undefined : { timeout, maxTotalTimeout: timeout });
}
