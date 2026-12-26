import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createCliRuntime } from "../../dist/src/runtime.js";
import { createCliServer } from "../../dist/src/server/index.js";
import { context } from "./config.mjs";
import { dataFolder } from "./fixtures.mjs";
import { replaceFetch, replaceWaits } from "../../../../../test/support/process.mjs";

export async function server(t, fake, { corpusRoot, folder, redact = (value) => value, waits = async () => {} }) {
  replaceFetch(t, fake.fetch);
  if (waits !== null) replaceWaits(t, waits);
  const data = folder ?? await dataFolder(t);
  const runtime = await createCliRuntime({ corpus_root: corpusRoot, catalog_root: data.catalog, downloads_root: data.downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, redact });
  const client = new Client({ name: "cli-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcp = createCliServer(runtime);
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await runtime.close(); });
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    return JSON.parse(result.content[0].text);
  };
  const settle = async (reply, args) => {
    let current = reply;
    for (let attempt = 0; attempt < 200 && current.status === "running"; attempt += 1) {
      await runtime.environment.registry.idle();
      current = await call(current.status_tool, { subject: args.subject, run_id: current.run_id, step: current.step });
    }
    return current;
  };
  return { data, runtime, client, call, settle };
}
