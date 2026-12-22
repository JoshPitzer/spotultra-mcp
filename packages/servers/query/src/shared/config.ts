import errors from "../../config/shared/errors.json" with { type: "json" };
import tools from "../../config/tools.json" with { type: "json" };

const [tool] = tools.tools;

export const sharedConfig = { errors, tools: tools.tools, languages: tool!.input_schema.properties.language.enum };
