import { operationsConfig } from "./config.js";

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

export function slotValues(operation: ConfiguredOperation, given: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(operation.slots).filter(([name]) => given[name] !== undefined).map(([name, slot]) => [slot, given[name]]));
}
