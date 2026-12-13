const referenced = ["constraint", "accepts", "members", "schema"];

function rowsOf(table) {
  if (table === undefined) return [];
  return table.rows.map((row) => Object.fromEntries(table.columns.map((column, index) => [column, row[index]]).filter(([, value]) => value !== null)));
}

function resolved(entry, details) {
  const parts = details.schema_parts ?? {};
  const notes = details.notes ?? {};
  const shown = Object.fromEntries(Object.entries(entry).map(([name, value]) => [name, referenced.includes(name) ? parts[String(value)] : name === "note" ? notes[String(value)] : value]));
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
