import type { DiscriminatorDefinition } from "../model/types.js";
import { arrayItems, memberPrefix } from "../../shared/addresses.js";

export interface ScopeLookup {
  readonly present: boolean;
  readonly value: unknown;
}

export type ScopeRead = (path: string) => ScopeLookup;

function enclosingDiscriminator(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition): DiscriminatorDefinition | undefined {
  const scope = definition.scope;
  return scope === undefined ? undefined : definitions.find((entry) => entry.path === scope.path);
}

export function discriminatorApplies(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition, read: ScopeRead): boolean {
  const scope = definition.scope;
  if (scope === undefined) return true;
  const enclosing = enclosingDiscriminator(definitions, definition);
  if (enclosing === undefined || !discriminatorApplies(definitions, enclosing, read)) return false;
  const found = read(enclosing.path);
  return found.present && scope.values.some((value) => value === found.value);
}

export function enclosingPaths(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition): readonly string[] {
  const paths: string[] = [];
  for (let enclosing = enclosingDiscriminator(definitions, definition); enclosing !== undefined; enclosing = enclosingDiscriminator(definitions, enclosing)) paths.push(enclosing.path);
  return paths;
}

function within(member: string, offered: string): boolean {
  return member === offered || member.startsWith(memberPrefix(offered)) || member.startsWith(arrayItems(offered));
}

function governingMembers(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition, read: ScopeRead): readonly string[] {
  let enclosing = enclosingDiscriminator(definitions, definition);
  while (enclosing !== undefined && !discriminatorApplies(definitions, enclosing, read)) enclosing = enclosingDiscriminator(definitions, enclosing);
  if (enclosing === undefined) return [];
  const found = read(enclosing.path);
  return (found.present ? enclosing.branches.find((entry) => entry.value === found.value) : undefined)?.members ?? [];
}

export function membersOutsideScope(definitions: readonly DiscriminatorDefinition[], definition: DiscriminatorDefinition, read: ScopeRead): readonly string[] {
  const governing = governingMembers(definitions, definition, read);
  return [...new Set(definition.branches.flatMap((branch) => branch.members))].filter((member) => !governing.some((entry) => within(member, entry)));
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
