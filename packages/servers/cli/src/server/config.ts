import identity from "../../config/server/identity.json" with { type: "json" };
import workSchema from "../../config/server/work-schema.json" with { type: "json" };
import result from "../../config/server/result.json" with { type: "json" };
import tools from "../../config/tools.json" with { type: "json" };

export const serverConfig = { identity, result, workSchema, tools: tools.tools };
