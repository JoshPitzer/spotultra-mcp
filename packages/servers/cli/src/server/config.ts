import identity from "../../config/server/identity.json" with { type: "json" };
import workSchema from "../../config/server/work-schema.json" with { type: "json" };
import result from "../../config/server/result.json" with { type: "json" };
import { sharedConfig } from "../shared/config.js";

export const serverConfig = { identity, result, workSchema, tools: sharedConfig.tools };
