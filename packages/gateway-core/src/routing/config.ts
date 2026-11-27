import comparisons from "../../config/routing/comparisons.json" with { type: "json" };
import diagnostics from "../../config/routing/diagnostics.json" with { type: "json" };
import gateway from "../../config/routing/gateway.json" with { type: "json" };
import requests from "../../config/routing/requests.json" with { type: "json" };
import spooled from "../../config/routing/spooled.json" with { type: "json" };
import tools from "../../config/routing/tools.json" with { type: "json" };

export const routingConfig = { comparisons, diagnostics, gateway, requests, spooled, tools };
