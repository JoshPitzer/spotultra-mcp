import dimensions from "../../config/server/dimensions.json" with { type: "json" };
import errors from "../../config/server/errors.json" with { type: "json" };
import form from "../../config/server/form.json" with { type: "json" };
import identity from "../../config/server/identity.json" with { type: "json" };
import result from "../../config/server/result.json" with { type: "json" };
import schema from "../../config/server/schema.json" with { type: "json" };
import shapes from "../../config/server/shapes.json" with { type: "json" };
import tools from "../../config/tools.json" with { type: "json" };

export const serverConfig = { dimensions, errors, form, identity, result, schema, shapes, tools: tools.tools };
