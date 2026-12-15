import { pattern, retiredError, type OperationCatalog } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import { operationsConfig } from "./config.js";

type DeployType = keyof typeof operationsConfig.deploy_types;
export type ScheduleType = keyof typeof operationsConfig.schedules;

export interface ConfiguredOperation {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly slots: Readonly<Record<string, string>>;
}

export interface OperationIdentity {
  readonly plane: string;
  readonly id: string;
  readonly operation_sha256: string;
}

export type OperationIdentities = ReadonlyMap<string, OperationIdentity>;

export interface Columns {
  readonly workspace: ConfiguredOperation;
  readonly personal?: ConfiguredOperation;
}

export const operations: Readonly<Record<keyof typeof operationsConfig.operations, Columns>> = operationsConfig.operations;

const admin = pattern(operationsConfig.admin_path);

export function checkOperations(catalog: OperationCatalog, tracking: readonly ConfiguredOperation[] = []): OperationIdentities {
  const identities = new Map<string, OperationIdentity>();
  const columns: Columns[] = [...Object.values(operations), ...tracking.map(workspace => ({ workspace }))];
  for (const { workspace, personal } of columns) {
    for (const configured of personal === undefined ? [workspace] : [workspace, personal]) {
      let entry;
      try { entry = catalog.entry(configured.id); } catch { refuse(errors.operation_mismatch, configured.id); }
      if (entry.operation !== configured.name || entry.path !== configured.path) refuse(errors.operation_mismatch, configured.id);
      if (admin.test(entry.path)) refuse(errors.operation_admin, configured.id);
      if (entry.retired !== undefined) throw retiredError(entry.id, entry.retired);
      identities.set(configured.id, { plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256 });
    }
  }
  return identities;
}

export function operationFor(columns: Columns, personal: boolean): ConfiguredOperation {
  return personal && columns.personal !== undefined ? columns.personal : columns.workspace;
}

interface DeployRoles {
  readonly create: Columns;
  readonly update: Columns | undefined;
  readonly format: string | undefined;
}

export function deployRoles(type: string): DeployRoles | undefined {
  if (!Object.hasOwn(operationsConfig.deploy_types, type)) return undefined;
  const roles: { readonly create: string; readonly update?: string; readonly format?: string } = operationsConfig.deploy_types[type as DeployType];
  return {
    create: operations[roles.create as keyof typeof operations],
    update: roles.update === undefined ? undefined : operations[roles.update as keyof typeof operations],
    format: roles.format,
  };
}

export function rolesFor(type: ScheduleType): { readonly read: Columns; readonly write: Columns } {
  const roles = operationsConfig.schedules[type];
  return { read: operations[roles.read as keyof typeof operations], write: operations[roles.write as keyof typeof operations] };
}

export function scheduleRoles(type: string): { readonly read: Columns; readonly write: Columns } | undefined {
  return Object.hasOwn(operationsConfig.schedules, type) ? rolesFor(type as ScheduleType) : undefined;
}

export function slotValues(operation: ConfiguredOperation, given: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(operation.slots).filter(([name]) => given[name] !== undefined).map(([name, slot]) => [slot, given[name]]));
}
