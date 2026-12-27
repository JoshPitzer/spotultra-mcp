import { readGrants, writeGrants } from "./grants.js";
import type { AccountSelection, AuthenticationIdentity, AuthenticationInput } from "./types.js";

export async function recordGrants(input: AuthenticationInput, identity: AuthenticationIdentity, selection: AccountSelection, resources: readonly string[], granted: Readonly<Record<string, readonly string[]>>): Promise<void> {
  const optional = resources.filter((resource) => input.settings.resources[resource]?.optional === true);
  if (!optional.length) return;
  const kept = { ...await readGrants(identity, selection, input.settings.cache.metadata_max_bytes) };
  for (const resource of optional) {
    if (granted[resource] === undefined) delete kept[resource];
    else kept[resource] = granted[resource];
  }
  await writeGrants(identity, selection, kept);
}
