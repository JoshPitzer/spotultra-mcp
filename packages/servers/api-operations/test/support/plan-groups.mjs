function groupEntries(groups = []) {
  return groups.flatMap((group) => group.goals.flatMap((goal) => group.inputs.map(({ member, ...entry }) => ({ ref: `${goal}/${member}`, ...entry }))));
}

export function optionalEntries(plan) {
  return groupEntries(plan.optional);
}

export function writtenListEntries(plan) {
  return groupEntries(plan.written_lists?.lists);
}
