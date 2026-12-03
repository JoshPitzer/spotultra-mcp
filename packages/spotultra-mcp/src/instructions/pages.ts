import { GatewayError } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import { configurationConfig } from "../configuration/config.js";
import type { ApplicationConfiguration, InstructionPage, InstructionSet, RuntimeSettings } from "../configuration/types.js";
import { instructionsConfig } from "./config.js";

const separator = configurationConfig.load.topic_separator;
const { errors, pages: layout } = instructionsConfig;
const lineEnd = configurationConfig.files.line_end;
const blockBreak = lineEnd + lineEnd;

function parentOf(topic: string): string | undefined {
  const index = topic.lastIndexOf(separator);
  return index === -1 ? undefined : topic.slice(0, index);
}

function childrenOf(set: InstructionSet, topic: string | undefined): readonly InstructionPage[] {
  return set.topics.filter((page) => parentOf(page.name) === topic);
}

type TopicEntry = Pick<InstructionPage, "name" | "description">;
type CliGuidance = TopicEntry & { readonly route: string; readonly text: string };

function entries(pages: readonly TopicEntry[]): string {
  return pages.map((page) => fill(layout.entry, { name: page.name, description: page.description })).join(lineEnd);
}

export function launcherFor(settings: RuntimeSettings, entryPath: string): string {
  return `${settings.onboarding.server.command}${settings.onboarding.program_separator}${entryPath}`;
}

export function programFor(configuration: ApplicationConfiguration): string {
  return launcherFor(configuration.settings, configuration.entry_path);
}

function unknownTopic(configuration: ApplicationConfiguration, topic: string, unknown?: readonly string[]): GatewayError {
  const topics = childrenOf(configuration.instructions, undefined).map((candidate) => candidate.name);
  return new GatewayError(errors.topic_unknown, fill(configuration.settings.tools.instructions.unknown_topic, { topic }), unknown === undefined ? { topics } : { topics, unknown: [...unknown] });
}

export function renderPage(configuration: ApplicationConfiguration, topic?: string, cli?: CliGuidance): string {
  const set = configuration.instructions;
  const labels = configuration.settings.tools.instructions;
  const page = topic === undefined ? undefined : set.topics.find((candidate) => candidate.name === topic);
  if (topic !== undefined && page === undefined) throw unknownTopic(configuration, topic);
  const values = { program: programFor(configuration), cli_route: cli ? cli.route + layout.cli_route_separator : "" };
  const parts = page === undefined ? [fill(set.content, values).trim()] : [fill(layout.title, { name: page.name }), fill(page.content, values).trim()];
  const children = childrenOf(set, topic);
  const next = topic === undefined && cli ? [cli, ...children] : children;
  if (next.length) parts.push(fill(layout.heading, { text: labels.next_heading }), labels.next_hint, entries(next));
  const related = (page?.related ?? []).flatMap((name) => set.topics.filter((candidate) => candidate.name === name));
  if (related.length) parts.push(fill(layout.heading, { text: labels.related_heading }), entries(related));
  if (page !== undefined) {
    const parent = parentOf(page.name);
    parts.push(fill(layout.parent, { label: labels.parent_label, parent: parent === undefined ? labels.first_page_label : fill(layout.code, { name: parent }) }));
  }
  return parts.join(blockBreak) + lineEnd;
}

export function renderPages(configuration: ApplicationConfiguration, topics: readonly string[], cli?: CliGuidance): string {
  const render = (topic?: string): string => cli !== undefined && topic === cli.name ? cli.text : renderPage(configuration, topic, cli);
  if (topics.length <= 1) return render(topics[0]);
  const unknown = topics.filter((topic) => topic !== cli?.name && !configuration.instructions.topics.some((page) => page.name === topic));
  const [first] = unknown;
  if (first !== undefined) throw unknownTopic(configuration, first, unknown);
  return topics.map(render).join(lineEnd);
}

function renderSection(page: InstructionPage, values: Readonly<Record<string, string>>): string {
  return fill(layout.title, { name: page.name }) + blockBreak + fill(page.content, values).trim();
}

export function renderSequence(set: InstructionSet, values: Readonly<Record<string, string>>): string {
  return [fill(set.content, values).trim(), ...set.topics.map((page) => renderSection(page, values))].join(blockBreak) + lineEnd;
}

export function renderOverview(set: InstructionSet, values: Readonly<Record<string, string>>, heading: string, shown: readonly string[]): string {
  const sections = set.topics.filter((page) => shown.includes(page.name)).map((page) => renderSection(page, values));
  return [fill(set.content, values).trim(), fill(layout.heading, { text: heading }), entries(set.topics), ...sections].join(blockBreak) + lineEnd;
}
