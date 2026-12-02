import { configurationConfig } from "./config.js";

const placeholder = new RegExp(configurationConfig.text.placeholder.source, configurationConfig.text.placeholder.flags);
const contextPlaceholder = new RegExp(configurationConfig.catalog.placeholder.source, configurationConfig.catalog.placeholder.flags);

function replaced(pattern: RegExp, template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(pattern, (whole, name: string) => values[name] ?? whole);
}

export function fill(template: string, values: Readonly<Record<string, string>>): string {
  return replaced(placeholder, template, values);
}

export function fillContext(template: string, values: Readonly<Record<string, string>>): string {
  return replaced(contextPlaceholder, template, values);
}
