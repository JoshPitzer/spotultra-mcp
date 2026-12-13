import carried from "../../config/server/carried.json" with { type: "json" };
import format from "../../config/server/format.json" with { type: "json" };
import search from "../../config/server/search.json" with { type: "json" };
import { presentationConfig } from "../presentation/config.js";

export { carried, search };

export const serverConfig = { errors: presentationConfig.errors, format: { ...presentationConfig.format, ...format } };
