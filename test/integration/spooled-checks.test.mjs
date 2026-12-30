import { readdirSync, readFileSync } from "node:fs";
import { advertisedSchema } from "../../packages/servers/api-operations/dist/src/server/schemas.js";
import { registerSpooledParityTests } from "../../packages/servers/api-operations/test/support/spooled-parity.mjs";
import { registerSpooledSweepTests } from "../../packages/servers/api-operations/test/support/sweep-spooled-checks.mjs";

const runtime = JSON.parse(readFileSync(new URL("../../packages/spotultra-mcp/config/runtime.json", import.meta.url), "utf8"));
const serversFolder = new URL("../../packages/servers/", import.meta.url);
const advertised = new Map([["api-operations", advertisedSchema]]);
const schemaOf = (server, schema) => advertised.get(server)?.(schema) ?? schema;
const servers = readdirSync(serversFolder, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => ({
    name: entry.name,
    tools: JSON.parse(readFileSync(new URL(`${entry.name}/config/tools.json`, serversFolder), "utf8")).tools
      .map((tool) => ({ ...tool, input_schema: schemaOf(entry.name, tool.input_schema) })),
  }));
const { threshold_bytes: threshold, check_max_bytes: ceiling } = runtime.stdio.spool;

registerSpooledParityTests({ ceiling });
registerSpooledSweepTests({ threshold, ceiling, servers });
