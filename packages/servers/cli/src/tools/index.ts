import type { ToolWork } from "../work/steps.js";
import { bindConnections, settleBind } from "./bind.js";
import { deleteModel, settleDelete } from "./delete.js";
import { readOneLakeFile, settleWrite, writeOneLakeFile } from "./files.js";
import { runItemJob, settleJob } from "./jobs.js";
import { checkDeploy, deployItem, settleDeploy } from "./deploy.js";
import { readModelShape, runQueries } from "./queries.js";
import { readConnections, readDataSources, readModel, readRefreshHistory, readReport, readWorkspace } from "./reads.js";
import { refreshModel, settleRefresh } from "./refresh.js";
import { configureSchedule, readRefreshSchedule, scheduleOf, settleSchedule } from "./schedule.js";
import { createShortcut, settleShortcut } from "./shortcuts.js";
import { createWorkspace, findWorkspaces, listCapacities } from "./workspaces.js";
import type { CliPolicies } from "../operations/policies.js";
import type { Operations } from "../operations/table.js";

export interface ToolHandlers extends ToolWork {
  readonly check?: (args: Readonly<Record<string, unknown>>, operations: Operations, policies: CliPolicies) => void;
}

export const toolHandlers: Readonly<Record<string, ToolHandlers>> = {
  read_workspace: { work: readWorkspace, reads: true },
  read_connections: { work: readConnections, reads: true },
  find_workspaces: { work: findWorkspaces, reads: true },
  create_workspace: { work: createWorkspace, reads: false },
  list_capacities: { work: listCapacities, reads: true },
  read_model_shape: { work: readModelShape, reads: true },
  run_queries: { work: runQueries, reads: true },
  read_data_sources: { work: readDataSources, reads: true },
  read_refresh_history: { work: readRefreshHistory, reads: true },
  read_refresh_schedule: { work: readRefreshSchedule, reads: true },
  read_model: { work: readModel, reads: true },
  read_report: { work: readReport, reads: true },
  deploy_item: { work: deployItem, settle: settleDeploy, reads: false, check: (args, operations, policies) => checkDeploy(args, operations, policies.deploy) },
  bind_connections: { work: bindConnections, settle: settleBind, reads: false },
  refresh_model: { work: refreshModel, settle: settleRefresh, reads: false },
  configure_refresh_schedule: { work: configureSchedule, settle: settleSchedule, reads: false, check: (args, _operations, policies) => { scheduleOf(args as never, policies.schedule); } },
  delete_model: { work: deleteModel, settle: settleDelete, reads: false },
  run_item_job: { work: runItemJob, settle: settleJob, reads: false },
  write_onelake_file: { work: writeOneLakeFile, settle: settleWrite, reads: false },
  read_onelake_file: { work: readOneLakeFile, reads: true },
  create_shortcut: { work: createShortcut, settle: settleShortcut, reads: false },
};
