import { loadGaps, loadKin, type OperationCorpus } from "@spotultra/server-core";

export async function loadApiLayers({ catalog, sources }: OperationCorpus) {
  const kin = await loadKin(catalog.readText, catalog.list().map((entry) => ({ id: entry.id, effect: entry.effect, retired: entry.retired !== undefined })), sources);
  const gaps = await loadGaps(catalog.readText, catalog.list().map((entry) => ({ id: entry.id, retired: entry.retired !== undefined })));
  return { kin, gaps };
}
