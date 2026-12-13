import type { DiscriminatorBranch, DiscriminatorDefinition } from "../model/types.js";
import { arrayItems, memberPrefix } from "../../shared/addresses.js";

export interface ScopeLookup {
  readonly present: boolean;
  readonly value: unknown;
}

export type ScopeRead = (path: string) => ScopeLookup;

function enclosingDiscriminators(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition): readonly DiscriminatorDefinition[] {
  const scope = definition.scope;
  const index = definitions.indexOf(definition);
  return scope === undefined || index < 0 ? [] : definitions.slice(0, index).filter((entry) => entry.path === scope.path);
}

export function discriminatorApplies(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition, read: ScopeRead): boolean {
  const scope = definition.scope;
  if (scope === undefined) return true;
  const found = read(scope.path);
  if (!found.present || !scope.values.some((value) => value === found.value)) return false;
  return enclosingDiscriminators(definitions, definition).some((enclosing) => enclosing.branches.some((branch) => branch.value === found.value) && discriminatorApplies(definitions, enclosing, read));
}

function* enclosingLevels(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition): Generator<readonly DiscriminatorDefinition[]> {
  for (let level = enclosingDiscriminators(definitions, definition); level.length; level = [...new Set(level.flatMap((enclosing) => enclosingDiscriminators(definitions, enclosing)))]) yield level;
}

function chosenBranch(definition: DiscriminatorDefinition, read: ScopeRead): DiscriminatorBranch | undefined {
  const found = read(definition.path);
  return found.present ? definition.branches.find((entry) => entry.value === found.value) : undefined;
}

function heldByOtherApplying(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition, read: ScopeRead): readonly string[] {
  const applying = definitions.filter((other) => other !== definition && other.path === definition.path && discriminatorApplies(definitions, other, read));
  return applying.flatMap((other) => {
    const chosen = chosenBranch(other, read);
    return chosen === undefined ? [] : heldMembers(definitions, other, chosen, read);
  });
}

export function heldMembers(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition, branch: DiscriminatorBranch, read: ScopeRead): readonly string[] {
  const held = [...branch.members];
  const index = definitions.indexOf(definition);
  for (const nested of index < 0 ? [] : definitions.slice(index + 1)) {
    if (nested.scope?.path !== definition.path || !nested.scope.values.includes(branch.value) || !branch.members.includes(nested.path)) continue;
    const chosen = chosenBranch(nested, read);
    if (chosen !== undefined) held.push(...heldMembers(definitions, nested, chosen, read));
  }
  return held;
}

export function enclosingPaths(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition): readonly string[] {
  const paths: string[] = [];
  for (const level of enclosingLevels(definitions, definition)) {
    for (const enclosing of level) if (!paths.includes(enclosing.path)) paths.push(enclosing.path);
  }
  return paths;
}

function within(member: string, offered: string): boolean {
  return member === offered || member.startsWith(memberPrefix(offered)) || member.startsWith(arrayItems(offered));
}

function governingMembers(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition, read: ScopeRead): readonly string[] {
  for (const level of enclosingLevels(definitions, definition)) {
    const applying = level.filter((candidate) => discriminatorApplies(definitions, candidate, read));
    if (applying.length) return applying.flatMap((enclosing) => chosenBranch(enclosing, read)?.members ?? []);
  }
  return [];
}

export function membersOutsideScope(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition, read: ScopeRead): readonly string[] {
  const allowed = [...governingMembers(definitions, definition, read), ...heldByOtherApplying(definitions, definition, read)];
  return [...new Set(definition.branches.flatMap((branch) => branch.members))].filter((member) => !allowed.some((entry) => within(member, entry)));
}

export function contextRead(root: unknown, elements: ReadonlyMap<string, unknown>, readAt: (container: unknown, path: string) => ScopeLookup): ScopeRead {
  return (path) => {
    let context: string | undefined;
    for (const candidate of elements.keys()) {
      if (path.startsWith(memberPrefix(candidate)) && (context === undefined || candidate.length > context.length)) context = candidate;
    }
    return context === undefined ? readAt(root, path) : readAt(elements.get(context), path.slice(memberPrefix(context).length));
  };
}
