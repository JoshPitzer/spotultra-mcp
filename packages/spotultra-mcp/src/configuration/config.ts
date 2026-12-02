import catalog from "../../config/configuration/catalog.json" with { type: "json" };
import errors from "../../config/configuration/errors.json" with { type: "json" };
import files from "../../config/configuration/files.json" with { type: "json" };
import load from "../../config/configuration/load.json" with { type: "json" };
import permissions from "../../config/configuration/permissions.json" with { type: "json" };
import requirements from "../../config/configuration/requirements.json" with { type: "json" };
import text from "../../config/configuration/text.json" with { type: "json" };

export const configurationConfig = { catalog, errors, files, load, permissions, requirements, text };
