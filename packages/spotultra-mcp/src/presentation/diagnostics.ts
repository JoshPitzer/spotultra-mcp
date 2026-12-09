import { GatewayError, type DiagnosticStore } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { dataConfig } from "../data/config.js";
import { DiagnosticLocationUnavailable, saveDiagnostic } from "../data/diagnostics.js";
import { dataLocationState } from "../data/status.js";
import { programFor } from "../instructions/pages.js";

export function createDiagnosticStore(configuration: ApplicationConfiguration): DiagnosticStore {
  return {
    async save(diagnostic) {
      const location = await dataLocationState(configuration);
      try {
        return await saveDiagnostic(location.downloads, diagnostic);
      } catch (error) {
        if (error instanceof DiagnosticLocationUnavailable) throw new GatewayError(dataConfig.errors.codes.home_required, fill(configuration.settings.data_messages.home_required, { program: programFor(configuration) }));
        throw error;
      }
    },
  };
}
