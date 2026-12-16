import { addressParts, contractsConfig, lifecycleConfig, pattern, shared } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";
import { exact, word } from "./validation.js";

const keys = contractsConfig.grammar.closed_keys;
const variable = pattern(lifecycleConfig.patterns.path_template_variable);

function invalid(): never {
  refuse(errors.shortcut_policy_invalid);
}

export function loadShortcutPolicy(checked: CheckedOperations) {
  const create = checked.operations.create_shortcut.workspace;
  const read = checked.operations.read_shortcut.workspace;
  const write = checked.resolved.get(create.id);
  const lookup = checked.resolved.get(read.id);
  const policy = write?.contract.sourceDocument.shortcut;
  if (!write || !lookup || !exact(policy, keys.shortcut) || !exact(policy.read, keys.shortcut_read) ||
      !word(policy.conflict_policy) || write.contract.method !== shared.http.methods.post ||
      lookup.contract.method !== shared.http.methods.get || write.contract.host !== lookup.contract.host ||
      write.contract.plane !== lookup.contract.plane || policy.read.plane !== lookup.contract.plane ||
      policy.read.spotultra_id !== lookup.contract.spotultraId ||
      !lookup.contract.path.startsWith(write.contract.path + shared.paths.separator)) invalid();
  const tail = lookup.contract.path.slice(write.contract.path.length + 1).split(shared.paths.separator);
  const names = [read.slots.path, read.slots.name];
  if (tail.length !== names.length || !names.every((slot, index) => {
    if (!slot) return false;
    const part = addressParts(slot);
    return part.section === shared.addresses.locations.path && variable.exec(tail[index]!)?.[1] === part.path;
  })) invalid();
  if (create.slots.workspace !== read.slots.workspace || create.slots.item !== read.slots.item) invalid();
  const conflict = write.slots.find(slot => slot.key === create.slots.conflict);
  if (!conflict || conflict.server_owned || conflict.descriptor.credential_input ||
      !conflict.descriptor.permitted_values?.includes(policy.conflict_policy)) invalid();
  for (const key of [create.slots.workspace, create.slots.item]) {
    if (!key || !lookup.slots.some(slot => slot.key === key && slot.required)) invalid();
  }
  if (!create.slots.target || !write.wrappers.includes(create.slots.target)) invalid();
  return Object.freeze({ conflict: policy.conflict_policy });
}
