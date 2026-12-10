import { GatewayError } from "@spotultra/gateway-core";
import { fileURLToPath } from "node:url";
import { configurationConfig } from "../configuration/config.js";
import { loadInstructionSet, loadRuntimeSettings, loadSetupPermissions } from "../configuration/load.js";
import { appSettings, permissionApis } from "../configuration/permissions.js";
import { fill } from "../configuration/text.js";
import type { InstructionPage, InstructionSet } from "../configuration/types.js";
import { launcherFor } from "../shared/launcher.js";
import { guidanceConfig } from "./config.js";
import { appValues, permissionValues } from "./values.js";

const layout = guidanceConfig.pages;
const lineEnd = configurationConfig.files.line_end;
const blockBreak = lineEnd + lineEnd;

function renderSection(page: InstructionPage, values: Readonly<Record<string, string>>): string {
  return fill(layout.title, { name: page.name }) + blockBreak + fill(page.content, values).trim();
}

function renderSequence(set: InstructionSet, values: Readonly<Record<string, string>>): string {
  return [fill(set.content, values).trim(), ...set.topics.map((page) => renderSection(page, values))].join(blockBreak) + lineEnd;
}

function renderOverview(set: InstructionSet, values: Readonly<Record<string, string>>, heading: string, shown: readonly string[]): string {
  const sections = set.topics.filter((page) => shown.includes(page.name)).map((page) => renderSection(page, values));
  const entries = set.topics.map((page) => fill(layout.entry, { name: page.name, description: page.description })).join(lineEnd);
  return [fill(set.content, values).trim(), fill(layout.heading, { text: heading }), entries, ...sections].join(blockBreak) + lineEnd;
}

export async function loadSetupGuidance(entry: string, section?: string): Promise<string> {
  const { root, files, settings } = await loadRuntimeSettings(entry);
  const document = await loadSetupPermissions(root, files);
  const set = await loadInstructionSet(root, files.setup, files.setup_schema);
  const program = launcherFor(settings, fileURLToPath(entry));
  const values = { ...permissionValues(permissionApis(document)), ...appValues(appSettings(document)), program };
  if (section === undefined) return renderOverview(set, values, settings.onboarding.sections_heading, settings.onboarding.first_sections);
  const topics = set.topics.filter((topic) => topic.name === section);
  if (!topics.length) throw new GatewayError(configurationConfig.errors.codes.setup_section_unknown, fill(settings.onboarding.section_unknown, { section, sections: set.topics.map((topic) => topic.name).join(settings.onboarding.separator) }));
  return renderSequence({ content: fill(settings.onboarding.section_heading, { section, program }), topics }, values);
}
