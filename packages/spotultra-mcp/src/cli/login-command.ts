import type { Authentication } from "@spotultra/authentication";
import type { JsonObject } from "@spotultra/gateway-core";
import { saveAuthenticationProfile } from "../configuration/profile.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { dataLocationState } from "../data/status.js";
import { recordTenant } from "../data/tenant.js";
import type { Arguments } from "./arguments.js";

export async function loginCommand(configuration: ApplicationConfiguration, authentication: Authentication, arguments_: Pick<Arguments, "consent" | "resource">): Promise<JsonObject> {
  const reply = await authentication.login({
    consent: arguments_.consent,
    ...(arguments_.resource ? { resource: arguments_.resource } : {}),
  });
  await saveAuthenticationProfile(configuration);
  await recordTenant(configuration, (await dataLocationState(configuration)).data_root, configuration.authentication.tenant_id);
  return reply;
}
