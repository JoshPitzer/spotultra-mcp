import { configurationConfig } from "./config.js";

const placeholder = new RegExp(configurationConfig.text.placeholder.source, configurationConfig.text.placeholder.flags);

export function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(placeholder, (whole, name: string) => values[name] ?? whole);
}
