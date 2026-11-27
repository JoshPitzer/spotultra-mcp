import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { GatewayError, type DiagnosticStore } from "@spotultra/gateway-core";
import { writePrivateJson } from "../configuration/files.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import { dataLocationState } from "./status.js";

const settings = dataConfig.diagnostics;

export function createDiagnosticStore(configuration: ApplicationConfiguration): DiagnosticStore {
  return {
    async save(diagnostic) {
      const location = await dataLocationState(configuration);
      if (location.downloads === undefined) throw new GatewayError(dataConfig.errors.codes.home_required, configuration.settings.data_messages.home_required);
      const path = join(location.downloads, settings.directory, `${randomUUID()}${settings.extension}`);
      await writePrivateJson(path, diagnostic);
      return path;
    },
  };
}
