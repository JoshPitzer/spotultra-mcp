import { dependencyHealth } from "@spotultra/authentication";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { authDependenciesConfig } from "./config.js";

export async function authDependencies(configuration: ApplicationConfiguration): Promise<JsonObject> {
  const health = await dependencyHealth();
  const message = fill(authDependenciesConfig.messages[health.state], {
    protection: health.protection ?? "",
    reason: health.reason ?? "",
    name: configuration.identity.name,
    version: configuration.identity.version,
    allowed: authDependenciesConfig.allow_scripts.join(authDependenciesConfig.list_separator),
  });
  return { state: health.state, protection: health.protection, message, ...(health.reason === undefined ? {} : { error: health.reason }) };
}
