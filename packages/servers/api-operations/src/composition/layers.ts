import { loadKin, type OperationCorpus } from "@spotultra/server-core";

export function loadApiKin({ catalog, sources }: OperationCorpus) {
  return loadKin(catalog.readText, catalog.list().map((entry) => ({ id: entry.id, effect: entry.effect, retired: entry.retired !== undefined })), sources);
}
