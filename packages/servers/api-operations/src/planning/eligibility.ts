import { documentedScopes, executorSettings, holdsAny, type OperationCatalog, type ProviderPolicy } from "@spotultra/server-core";

export function createPlanningEligibility(catalog: Pick<OperationCatalog, "list" | "readText">, optional: (resource: string) => Promise<readonly string[] | undefined> | undefined): (id: string) => Promise<boolean> {
  return async (id) => {
    const entry = catalog.list().find((candidate) => candidate.id === id);
    const provider = entry === undefined ? undefined : executorSettings.providers[entry.provider as keyof typeof executorSettings.providers] as ProviderPolicy | undefined;
    if (entry === undefined || provider === undefined) return false;
    if (provider.optional !== true) return true;
    const granted = await optional(provider.resource);
    return granted !== undefined && holdsAny(await documentedScopes(catalog.readText, entry.contract_path), granted);
  };
}
