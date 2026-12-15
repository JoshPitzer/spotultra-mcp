import { executorSettings, satisfiesScopes, type OperationCatalog, type ProviderPolicy } from "@spotultra/server-core";

export function createPlanningEligibility(catalog: Pick<OperationCatalog, "list">, optional: (resource: string) => Promise<readonly string[] | undefined> | undefined): (id: string) => Promise<boolean> {
  return async (id) => {
    const entry = catalog.list().find((candidate) => candidate.id === id);
    const provider = entry === undefined ? undefined : executorSettings.providers[entry.provider as keyof typeof executorSettings.providers] as ProviderPolicy | undefined;
    if (entry === undefined || provider === undefined) return false;
    if (provider.optional !== true) return true;
    const granted = await optional(provider.resource);
    return granted !== undefined && satisfiesScopes(entry.delegated_scopes, granted);
  };
}
