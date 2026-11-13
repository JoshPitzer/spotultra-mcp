import addresses from "../../config/execution/addresses.json" with { type: "json" };
import artifacts from "../../config/execution/artifacts.json" with { type: "json" };
import codes from "../../config/execution/codes.json" with { type: "json" };
import projection from "../../config/execution/projection.json" with { type: "json" };
import tickets from "../../config/execution/tickets.json" with { type: "json" };
import transport from "../../config/execution/transport.json" with { type: "json" };
import xml from "../../config/execution/xml.json" with { type: "json" };

export const executionConfig = { addresses, artifacts, codes, projection, tickets, transport, xml };
