import { readdirSync, readFileSync } from "node:fs";
import { registerSpooledParityTests } from "../../packages/servers/api-operations/test/support/spooled-parity.mjs";
import { registerSpooledSweepTests } from "../../packages/servers/api-operations/test/support/sweep-spooled-checks.mjs";

const runtime = JSON.parse(readFileSync(new URL("../../packages/spotultra-mcp/config/runtime.json", import.meta.url), "utf8"));
const serversFolder = new URL("../../packages/servers/", import.meta.url);
const servers = readdirSync(serversFolder, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => ({
    name: entry.name,
    tools: JSON.parse(readFileSync(new URL(`${entry.name}/config/tools.json`, serversFolder), "utf8")).tools,
  }));
const { threshold_bytes: threshold, check_max_bytes: ceiling } = runtime.stdio.spool;

registerSpooledParityTests({ ceiling });
registerSpooledSweepTests({ threshold, ceiling, servers });
