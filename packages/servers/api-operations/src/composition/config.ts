import engine from "../../config/engine.json" with { type: "json" };
import wirePolicies from "../../config/wire-policies.json" with { type: "json" };

export const compositionConfig = { engine, wire_policies: wirePolicies };
