import assert from "node:assert/strict";
import test from "node:test";
import { GatewayError } from "@spotultra/gateway-core";
import { admittedEndpoint } from "../dist/transports/streamable-http/admission.js";

const pattern = /^https:\/\/([a-z0-9]+-)?onelake\.dfs\.fabric\.microsoft\.com$/u;
const path = "/v1.0/workspaces/w/items/i/mcp";

function target(origin) {
  const endpoint = origin + path;
  return { endpoint, connection_key: endpoint, context: {}, definition: { id: "microsoft/onelake", kind: "microsoft", resource: "onelake", endpoint, name: "OneLake", description: "OneLake", context: [], keywords: [], requirements: [] } };
}

test("an origin pattern admits a regional Microsoft host and nothing else", () => {
  const admit = (origin) => admittedEndpoint(target(origin), new Set(), new Set(), "spotultra", [pattern]);
  assert.equal(admit("https://westeurope-onelake.dfs.fabric.microsoft.com").origin, "https://westeurope-onelake.dfs.fabric.microsoft.com");
  assert.equal(admit("https://onelake.dfs.fabric.microsoft.com").origin, "https://onelake.dfs.fabric.microsoft.com");
  for (const origin of ["https://westeurope-onelake.dfs.fabric.microsoft.com.example.invalid", "http://westeurope-onelake.dfs.fabric.microsoft.com", "https://example.invalid", "https://evil-onelake.dfs.fabric.microsoft.co"]) {
    assert.throws(() => admit(origin), GatewayError, origin);
  }
  assert.throws(() => admittedEndpoint(target("https://westeurope-onelake.dfs.fabric.microsoft.com"), new Set(), new Set(), "spotultra", []), GatewayError);
});
