import cliDiscovery from "../../config/data/cli-discovery.json" with { type: "json" };
import corpus from "../../config/data/corpus.json" with { type: "json" };
import diagnostics from "../../config/data/diagnostics.json" with { type: "json" };
import errors from "../../config/data/errors.json" with { type: "json" };
import npm from "../../config/data/npm.json" with { type: "json" };
import longPaths from "../../config/data/long-paths.json" with { type: "json" };
import processSettings from "../../config/data/process.json" with { type: "json" };
import setup from "../../config/data/setup.json" with { type: "json" };
import spool from "../../config/data/spool.json" with { type: "json" };
import relocation from "../../config/data/relocation.json" with { type: "json" };
import status from "../../config/data/status.json" with { type: "json" };
import syncFolders from "../../config/data/sync-folders.json" with { type: "json" };
import system from "../../config/data/system.json" with { type: "json" };
import tenant from "../../config/data/tenant.json" with { type: "json" };
import userAccess from "../../config/data/user-access.json" with { type: "json" };

export const dataConfig = { cli_discovery: cliDiscovery, corpus, diagnostics, errors, long_paths: longPaths, npm, process: processSettings, relocation, setup, spool, status, sync_folders: syncFolders, system, tenant, user_access: userAccess };
