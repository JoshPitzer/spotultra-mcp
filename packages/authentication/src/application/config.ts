import credentials from "../../config/application/credentials.json" with { type: "json" };
import errors from "../../config/application/errors.json" with { type: "json" };
import patterns from "../../config/application/patterns.json" with { type: "json" };
import status from "../../config/application/status.json" with { type: "json" };

export const applicationConfig = { credentials, errors, patterns, status };
