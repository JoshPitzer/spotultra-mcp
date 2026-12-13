const referenced = ["constraint", "accepts", "members", "schema"];

function rowsOf(table) {
  if (table === undefined) return [];
  return table.rows.map((row) => Object.fromEntries(table.columns.map((column, index) => [column, row[index]]).filter(([, value]) => value !== null)));
}

function part(reference, details) {
  const [key, ...segments] = reference.split("/");
  return segments.map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~")).reduce((value, segment) => value[segment], details.schema_parts[key]);
}

function resolved(entry, details) {
  const notes = details.notes ?? {};
  const shown = Object.fromEntries(Object.entries(entry).map(([name, value]) => [name, referenced.includes(name) ? part(value, details) : name === "note" ? notes[value] : value]));
  return entry.branches === undefined ? shown : { ...shown, branches: rowsOf(entry.branches).map(({ violations, alternatives, ...branch }) => ({ ...resolved(branch, details), violations: levelOf({ violations, alternatives }, details) })) };
}

function levelOf(level, details) {
  return [...rowsOf(level.violations), ...rowsOf(level.alternatives)].map((entry) => resolved(entry, details));
}

export function violationsOf(details) {
  return levelOf(details, details);
}

export function flatViolations(details) {
  const flat = (entries) => entries.flatMap((entry) => [entry, ...(entry.branches ?? []).flatMap((branch) => flat(branch.violations))]);
  return flat(violationsOf(details));
}
