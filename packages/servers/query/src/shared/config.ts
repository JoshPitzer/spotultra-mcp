import errors from "../../config/shared/errors.json" with { type: "json" };
import tools from "../../config/tools.json" with { type: "json" };

export const sharedConfig = { errors, tools: tools.tools };
