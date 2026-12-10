import errors from "../../config/server/errors.json" with { type: "json" };
import identity from "../../config/server/identity.json" with { type: "json" };
import result from "../../config/server/result.json" with { type: "json" };
import schema from "../../config/server/schema.json" with { type: "json" };
import instructions from "../../config/server/instructions.json" with { type: "json" };
import tools from "../../config/tools.json" with { type: "json" };

export const serverConfig = { errors, identity, instructions, result, schema, tools: tools.tools };
