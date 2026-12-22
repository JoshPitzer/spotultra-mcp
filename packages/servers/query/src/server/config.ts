import forms from "../../config/server/forms.json" with { type: "json" };
import identity from "../../config/server/identity.json" with { type: "json" };
import result from "../../config/server/result.json" with { type: "json" };
import { resultsConfig } from "../results/config.js";
import { sharedConfig } from "../shared/config.js";

export const serverConfig = { forms, identity, result, tools: sharedConfig.tools, default_rows: resultsConfig.default_rows, default_rows_marker: resultsConfig.default_rows_marker };
