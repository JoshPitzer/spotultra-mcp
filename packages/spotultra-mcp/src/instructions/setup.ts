import { GatewayError, type JsonObject } from "@spotultra/gateway-core";
import { fileURLToPath } from "node:url";
import { configurationConfig } from "../configuration/config.js";
import { readJson, resourcePath } from "../configuration/files.js";
import { loadInstructionSet, loadRuntimeSettings } from "../configuration/load.js";
import { permissionApis } from "../configuration/permissions.js";
import { fill } from "../configuration/text.js";
import { renderSequence } from "./pages.js";
import { permissionValues } from "./permissions.js";

export async function loadSetupGuidance(entry: string, section?: string): Promise<string> {
  const { root, manifest, settings } = await loadRuntimeSettings(entry);
  const files = manifest.spotultra as JsonObject;
  const permissions = permissionValues(permissionApis(await readJson(resourcePath(root, files.setup_permissions))));
  const set = await loadInstructionSet(root, files, files.setup);
  const values = { ...permissions, program: `${settings.onboarding.server.command}${settings.onboarding.program_separator}${fileURLToPath(entry)}` };
  if (section === undefined) return renderSequence(set, values);
  const topics = set.topics.filter((topic) => topic.name === section);
  if (!topics.length) throw new GatewayError(configurationConfig.errors.codes.setup_section_unknown, fill(settings.onboarding.section_unknown, { section, sections: set.topics.map((topic) => topic.name).join(settings.onboarding.separator) }));
  return renderSequence({ content: fill(settings.onboarding.section_heading, { section }), topics }, values);
}
