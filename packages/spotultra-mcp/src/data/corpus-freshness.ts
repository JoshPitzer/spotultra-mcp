import type { CorpusSettings } from "../configuration/types.js";

export function corpusCheckDue(settings: CorpusSettings, checked: string): boolean {
  const age = checked ? Date.now() - Date.parse(checked) : Number.POSITIVE_INFINITY;
  return !(age < settings.check_interval_ms);
}
