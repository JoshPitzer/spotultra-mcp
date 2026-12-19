import type { OperationCatalog } from "../catalog/index.js";
import { executionConfig } from "../execution/config.js";
import type { ServiceDiagnostics } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { digestHex } from "../shared/digest.js";
import { ApiOperationsError } from "../shared/errors.js";

const settings = executionConfig.service_errors;

export async function loadServiceDiagnostics(read: OperationCatalog["readText"]): Promise<ServiceDiagnostics> {
  let text: string;
  try { text = await read(shared.corpus.service_errors, shared.limits.contract_max_bytes); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === shared.files.missing_file_code) {
      throw new ApiOperationsError(settings.invalid.code, settings.invalid.message);
    }
    throw error;
  }
  if (digestHex(text) !== settings.profile_sha256) throw new ApiOperationsError(settings.invalid.code, settings.invalid.message);
  const profile = JSON.parse(text) as ServiceDiagnostics;
  for (const detail of profile.detail_codes) Object.freeze(detail);
  for (const value of Object.values(profile)) Object.freeze(value);
  return Object.freeze(profile);
}
