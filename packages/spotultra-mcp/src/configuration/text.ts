export function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([a-z_]+)\}/gu, (whole, name: string) => values[name] ?? whole);
}
