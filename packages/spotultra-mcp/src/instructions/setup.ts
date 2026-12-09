import { GatewayError } from "@spotultra/gateway-core";
import { fileURLToPath } from "node:url";
import { configurationConfig } from "../configuration/config.js";
import { loadInstructionSet, loadRuntimeSettings, loadSetupPermissions } from "../configuration/load.js";
import { appSettings, permissionApis } from "../configuration/permissions.js";
import { fill } from "../configuration/text.js";
import { launcherFor } from "../shared/launcher.js";
import { renderOverview, renderSequence } from "./pages.js";
import { appValues, permissionValues } from "./permissions.js";

export async function loadSetupGuidance(entry: string, section?: string): Promise<string> {
  const { root, files, settings } = await loadRuntimeSettings(entry);
  const document = await loadSetupPermissions(root, files);
  const set = await loadInstructionSet(root, files, files.setup);
  const program = launcherFor(settings, fileURLToPath(entry));
  const values = { ...permissionValues(permissionApis(document)), ...appValues(appSettings(document)), program };
  if (section === undefined) return renderOverview(set, values, settings.onboarding.sections_heading, settings.onboarding.first_sections);
  const topics = set.topics.filter((topic) => topic.name === section);
  if (!topics.length) throw new GatewayError(configurationConfig.errors.codes.setup_section_unknown, fill(settings.onboarding.section_unknown, { section, sections: set.topics.map((topic) => topic.name).join(settings.onboarding.separator) }));
  return renderSequence({ content: fill(settings.onboarding.section_heading, { section, program }), topics }, values);
}
