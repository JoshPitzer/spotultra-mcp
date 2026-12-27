import authority from "../config/authority.json" with { type: "json" };
import azureCli from "../config/azure-cli.json" with { type: "json" };
import dependencies from "../config/dependencies.json" with { type: "json" };
import errors from "../config/errors.json" with { type: "json" };
import files from "../config/files.json" with { type: "json" };
import inspection from "../config/inspection.json" with { type: "json" };
import login from "../config/login.json" with { type: "json" };
import patterns from "../config/patterns.json" with { type: "json" };
import platforms from "../config/platforms.json" with { type: "json" };
import status from "../config/status.json" with { type: "json" };

export const authenticationConfig = { authority, azureCli, dependencies, errors, files, inspection, login, patterns, platforms, status };
