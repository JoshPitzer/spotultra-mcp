import app from "../../config/instructions/app-values.json" with { type: "json" };
import errors from "../../config/instructions/errors.json" with { type: "json" };
import launcher from "../../config/instructions/launcher.json" with { type: "json" };
import pages from "../../config/instructions/pages.json" with { type: "json" };
import permissions from "../../config/instructions/permission-values.json" with { type: "json" };

export const instructionsConfig = { app, errors, launcher, pages, permissions };
