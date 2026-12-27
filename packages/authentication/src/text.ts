import { authenticationConfig } from "./config.js";

const { placeholder: source } = authenticationConfig.patterns;
const placeholder = new RegExp(source.source, source.flags);

export function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(placeholder, (whole, name: string) => values[name] ?? whole);
}
