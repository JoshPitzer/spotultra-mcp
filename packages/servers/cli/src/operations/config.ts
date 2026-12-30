import { exchange } from "../shared/config.js";
import scheduleSchema from "../../config/operations/schedule-schema.json" with { type: "json" };
import deploySchema from "../../config/operations/deploy-schema.json" with { type: "json" };
import refreshSchema from "../../config/operations/refresh-schema.json" with { type: "json" };
import jobSchema from "../../config/operations/job-schema.json" with { type: "json" };
import querySchema from "../../config/operations/query-schema.json" with { type: "json" };
import responseSchema from "../../config/operations/response-schema.json" with { type: "json" };
import capabilities from "../../config/operations/capabilities.json" with { type: "json" };
import execution from "../../config/operations/execution.json" with { type: "json" };
import schema from "../../config/operations/bindings.json" with { type: "json" };

export const operationsConfig = {
  ...execution,
  arguments: Object.freeze({ ...exchange.arguments, ...execution.arguments }),
  capabilities, schema, jobSchema, refreshSchema, scheduleSchema, deploySchema, querySchema, responseSchema,
};
