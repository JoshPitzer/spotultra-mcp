import { GatewayError } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, InstructionPage, InstructionSet } from "../configuration/types.js";

const separator = "/";

function parentOf(topic: string): string | undefined {
  const index = topic.lastIndexOf(separator);
  return index === -1 ? undefined : topic.slice(0, index);
}

function childrenOf(set: InstructionSet, topic: string | undefined): readonly InstructionPage[] {
  return set.topics.filter((page) => parentOf(page.name) === topic);
}

export function programFor(configuration: ApplicationConfiguration): string {
  return `${configuration.settings.onboarding.server.command} ${configuration.entry_path}`;
}

export function renderPage(configuration: ApplicationConfiguration, topic?: string): string {
  const set = configuration.instructions;
  const labels = configuration.settings.tools.instructions;
  const page = topic === undefined ? undefined : set.topics.find((candidate) => candidate.name === topic);
  if (topic !== undefined && page === undefined) throw new GatewayError("instruction_topic_unknown", fill(labels.unknown_topic, { topic }), { topics: childrenOf(set, undefined).map((candidate) => candidate.name) });
  const values = { program: programFor(configuration) };
  const parts = page === undefined ? [fill(set.content, values).trim()] : [`# ${page.name}`, fill(page.content, values).trim()];
  const children = childrenOf(set, topic);
  if (children.length) parts.push(`## ${labels.next_heading}`, labels.next_hint, children.map((child) => `- \`${child.name}\`: ${child.description}`).join("\n"));
  const related = (page?.related ?? []).flatMap((name) => set.topics.filter((candidate) => candidate.name === name));
  if (related.length) parts.push(`## ${labels.related_heading}`, related.map((entry) => `- \`${entry.name}\`: ${entry.description}`).join("\n"));
  if (page !== undefined) {
    const parent = parentOf(page.name);
    parts.push(`${labels.parent_label} ${parent === undefined ? labels.first_page_label : `\`${parent}\``}`);
  }
  return `${parts.join("\n\n")}\n`;
}

export function renderSequence(set: InstructionSet, values: Readonly<Record<string, string>>): string {
  const sections = set.topics.map((page) => `# ${page.name}\n\n${fill(page.content, values).trim()}`);
  return `${[fill(set.content, values).trim(), ...sections].join("\n\n")}\n`;
}
