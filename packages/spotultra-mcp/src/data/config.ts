import corpus from "../../config/data/corpus.json" with { type: "json" };
import diagnostics from "../../config/data/diagnostics.json" with { type: "json" };
import errors from "../../config/data/errors.json" with { type: "json" };
import git from "../../config/data/git.json" with { type: "json" };
import processSettings from "../../config/data/process.json" with { type: "json" };
import setup from "../../config/data/setup.json" with { type: "json" };
import spool from "../../config/data/spool.json" with { type: "json" };
import status from "../../config/data/status.json" with { type: "json" };
import tenant from "../../config/data/tenant.json" with { type: "json" };
import userAccess from "../../config/data/user-access.json" with { type: "json" };

export const dataConfig = { corpus, diagnostics, errors, git, process: processSettings, setup, spool, status, tenant, user_access: userAccess };
