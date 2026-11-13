import { pattern } from "../shared/pattern.js";
import { catalogConfig } from "./config.js";

const { markdown } = catalogConfig;
const frontmatterBlock = pattern(markdown.frontmatter);
const frontmatterField = pattern(markdown.frontmatter_field);
const summarySection = pattern(markdown.summary_section);
const paragraphBreak = pattern(markdown.paragraph_break);
const searchTerm = pattern(markdown.search_term);
const whitespaceRun = pattern(markdown.whitespace_run);

export interface MarkdownDocument {
  readonly fields: Readonly<Record<string, string>>;
  readonly body: string;
}

export function parseMarkdown(text: string): MarkdownDocument {
  const block = frontmatterBlock.exec(text);
  const fields: Record<string, string> = {};
  for (const match of (block?.[1] ?? "").matchAll(frontmatterField)) fields[match[1] as string] = match[2] as string;
  return { fields, body: block ? text.slice(block[0].length) : text };
}

export function summaryOf(document: MarkdownDocument): string {
  const section = summarySection.exec(document.body)?.[1]?.trim() ?? "";
  return (section.split(paragraphBreak)[0] ?? "").replace(whitespaceRun, markdown.whitespace_replacement).trim();
}

export function searchTermsOf(document: MarkdownDocument): string[] {
  return [...document.body.matchAll(searchTerm)].map((match) => match[1] as string);
}
