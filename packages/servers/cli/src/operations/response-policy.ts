import { collectionPath, isLoaded, isObject, recordMemberPath, shared, type ListEntry, type OperationCorpus } from "@spotultra/server-core";
import schema from "../../config/tools/workspaces.json" with { type: "json" };
import { errors, refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";
import type { ConfiguredOperation } from "./table.js";
import { exact, word } from "./validation.js";

const types = shared.contract.member_types;

function invalid(): never {
  refuse(errors.response_policy_invalid);
}

function column(list: ListEntry, address: string | null | undefined): string {
  const path = address && recordMemberPath(list.records, address);
  if (!path || path.length !== 1 || !word(path[0])) invalid();
  return path[0];
}

interface Member {
  readonly name: string;
  readonly type: string;
  readonly format?: string;
  readonly enum_ref?: number;
  readonly sensitivity?: unknown;
}

function field(members: readonly Member[], name: string, uuid = false) {
  const found = members.find(m => m.name === name);
  if (found?.type !== types.string || found.sensitivity || (uuid && found.format !== shared.formats.names.uuid)) invalid();
  return found;
}

function named({ list, members }: { list: ListEntry; members: readonly Member[] }) {
  if (list.key?.length !== 1) invalid();
  const id = column(list, list.key[0]);
  const name = column(list, list.name);
  if (id === name) invalid();
  field(members, id, true);
  field(members, name);
  return Object.freeze({ id, name });
}

export async function loadResponsePolicy(corpus: OperationCorpus, checked: CheckedOperations) {
  const { operations, resolved } = checked;
  const collections = new Map<string, string>();
  function read(binding?: ConfiguredOperation) {
    const result = binding && resolved.get(binding.id);
    if (!result || result.contract.responseVariants.length !== 1) invalid();
    const variant = result.contract.responseVariants[0]!;
    const members = variant.root?.members;
    if (!members || variant.root?.type !== types.object) invalid();
    return { variant, members, result };
  }

  function records(binding?: ConfiguredOperation) {
    if (!binding) invalid();
    const { variant, members, result } = read(binding);
    const layer = corpus.sources.operation(binding.id);
    if (!isLoaded(layer) || layer.document.plane !== result.contract.plane ||
        layer.document.spotultra_id !== result.contract.spotultraId || layer.document.lists?.length !== 1) invalid();
    const list = layer.document.lists[0]!;
    const path = collectionPath(list.records);
    if (path?.length !== 1 || !word(path[0])) invalid();
    const name = path[0];
    if (variant.pagination && variant.pagination.collectionPath !== name ||
        variant.resultCollection && variant.resultCollection.collectionPath !== name) invalid();
    const rows = members.find(m => m.name === name && m.type === types.array);
    if (rows?.items?.type !== types.object || !rows.items.members || rows.sensitivity) invalid();
    collections.set(binding.id, name);
    return { list, members: rows.items.members };
  }

  const workspaces = records(operations.list_workspaces.workspace);
  const workspace = named(workspaces);
  const current = read(operations.read_workspace.workspace);
  const created = read(operations.create_workspace.workspace);
  const declaration = current.result.contract.sourceDocument.workspace;
  if (!isObject(declaration) || !isObject(declaration.personal)) invalid();
  const { member, value } = declaration.personal;
  if (!word(member) || !word(value)) invalid();
  const type = field(current.members, member);
  if (type.enum_ref === undefined || !current.result.enums.get(type.enum_ref)?.choices.values.includes(value)) invalid();
  for (const { members } of [current, created, workspaces]) {
    field(members, workspace.id, true);
    field(members, workspace.name);
    if (field(members, member).enum_ref !== type.enum_ref) invalid();
  }

  const capacities = records(operations.list_capacities.workspace);
  const capacity = named(capacities);
  let projection: unknown;
  try { projection = JSON.parse(await corpus.catalog.readText(shared.corpus.cli_responses, shared.limits.contract_max_bytes)); }
  catch { invalid(); }
  if (!exact(projection, schema.root) || !exact(projection.capacity, schema.capacity_reply)) invalid();
  const names = new Set([capacity.id, capacity.name]);
  const attributes = Object.entries(projection.capacity).map(([key, source]) => {
    if (!word(source) || names.has(source)) invalid();
    field(capacities.members, source);
    names.add(source);
    return Object.freeze({ key, source });
  });

  const connections = records(operations.list_connections.workspace);
  const connectionId = named(connections).id;
  const bound = records(operations.item_connections.workspace);
  field(bound.members, connectionId, true);
  for (const row of [operations.data_sources, operations.refresh_history]) {
    records(row.workspace);
    records(row.personal);
  }
  records(operations.job_instances.workspace);
  return Object.freeze({
    workspace, personal: Object.freeze({ member, value }), connectionId,
    capacity: Object.freeze({ ...capacity, attributes: Object.freeze(attributes) }),
    collection: (id: string) => collections.get(id),
  });
}

export type ResponsePolicy = Awaited<ReturnType<typeof loadResponsePolicy>>;
