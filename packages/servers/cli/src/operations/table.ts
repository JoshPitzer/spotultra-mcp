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

export type Operations = Readonly<Record<keyof typeof operationsConfig.capabilities, Columns>>;

export function operationFor(columns: Columns, personal: boolean): ConfiguredOperation {
  return personal && columns.personal !== undefined ? columns.personal : columns.workspace;
}

interface DeployRoles {
  readonly create: Columns;
  readonly update: Columns | undefined;
  readonly format: string | undefined;
}

export function deployRoles(operations: Operations, type: string): DeployRoles | undefined {
  if (!Object.hasOwn(operationsConfig.deploy_types, type)) return undefined;
  const roles: { readonly create: string; readonly update?: string; readonly format?: string } = operationsConfig.deploy_types[type as DeployType];
  return {
    create: operations[roles.create as keyof typeof operations],
    update: roles.update === undefined ? undefined : operations[roles.update as keyof typeof operations],
    format: roles.format,
  };
}

export function rolesFor(operations: Operations, type: ScheduleType): { readonly read: Columns; readonly write: Columns } {
  const roles = operationsConfig.schedules[type];
  return { read: operations[roles.read as keyof typeof operations], write: operations[roles.write as keyof typeof operations] };
}

export function scheduleRoles(operations: Operations, type: string): { readonly read: Columns; readonly write: Columns } | undefined {
  return Object.hasOwn(operationsConfig.schedules, type) ? rolesFor(operations, type as ScheduleType) : undefined;
}

export function slotValues(operation: ConfiguredOperation, given: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(operation.slots).filter(([name]) => given[name] !== undefined).map(([name, slot]) => [slot, given[name]]));
}
