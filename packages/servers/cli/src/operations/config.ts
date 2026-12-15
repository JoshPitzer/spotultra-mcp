import refreshSchema from "../../config/operations/refresh-schema.json" with { type: "json" };
import jobSchema from "../../config/operations/job-schema.json" with { type: "json" };
import capabilities from "../../config/operations/capabilities.json" with { type: "json" };
import execution from "../../config/operations/execution.json" with { type: "json" };
import schema from "../../config/operations/bindings.json" with { type: "json" };

export const operationsConfig = { ...execution, capabilities, schema, jobSchema, refreshSchema };
