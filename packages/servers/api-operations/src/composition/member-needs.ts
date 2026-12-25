import { contractsConfig, requestDescriptorAt, sourcesConfig, type DiscriminatorDefinition, type JsonValue, type LoadedOperationContract } from "@spotultra/server-core";
import type { MemberNeed } from "../planning/index.js";
import { bodyAddress } from "../planning/input-facts.js";

const { array_marker: marker, member_separator: separator } = sourcesConfig.addresses;
const { ownership, required_wrapper_when: wrapperWhen } = contractsConfig.grammar;
const root = "";

function objectOf(path: string): string {
  const end = path.lastIndexOf(separator);
  return end < 0 ? root : path.slice(0, end);
}

function rowOf(path: string): string {
  const end = path.lastIndexOf(marker + separator);
  return end < 0 ? root : path.slice(0, end + marker.length);
}

interface Need {
  readonly part: string;
  readonly when?: { readonly member: string; readonly values: readonly JsonValue[] };
}

export function memberNeeds(contract: LoadedOperationContract | undefined): (member: string) => MemberNeed | undefined {
  const members = contract?.body?.members ?? [];
  const wrappers = new Map((contract?.requiredWrappers ?? []).map((wrapper) => [wrapper.path, wrapper.when]));
  const discriminators = contract?.requestDiscriminators ?? [];

  const outermost = (container: string): Need => {
    if (container === root) return { part: root };
    return need(container.endsWith(marker) ? container.slice(0, -marker.length) : container) ?? { part: container };
  };
  const holderOf = (path: string): string => {
    for (let object = objectOf(path); object.length > rowOf(path).length; object = objectOf(object)) if (requestDescriptorAt(members, object) !== null) return object;
    return rowOf(path);
  };
  const chosen = ({ path, ownership: owner, branches }: DiscriminatorDefinition, member: string): Need => {
    const values = branches.filter((branch) => branch.required.includes(member)).map((branch) => branch.value);
    const selector = owner === ownership.derived ? outermost(objectOf(path)) : need(path);
    if (selector !== undefined && values.length === branches.length) return selector;
    return { part: (selector ?? outermost(objectOf(path))).part, when: { member: bodyAddress(path), values } };
  };
  function need(path: string): Need | undefined {
    const descriptor = requestDescriptorAt(members, path);
    if (descriptor !== null && "required" in descriptor && descriptor.required) return outermost(holderOf(path));
    const wrapper = wrappers.get(path);
    if (wrapper !== undefined) return wrapper === wrapperWhen.always ? { part: root } : outermost(objectOf(path));
    const definition = discriminators.find((entry) => entry.branches.some((branch) => branch.required.includes(path)));
    return definition === undefined ? undefined : chosen(definition, path);
  }
  return (member) => {
    const found = member.startsWith(bodyAddress(root)) ? need(member.slice(bodyAddress(root).length)) : undefined;
    return found === undefined ? undefined : { ...found, part: bodyAddress(found.part) };
  };
}
