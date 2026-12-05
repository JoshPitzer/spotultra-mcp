export function optionalEntries(plan) {
  return (plan.optional ?? []).flatMap((group) => group.goals.flatMap((goal) => group.inputs.map(({ member, ...entry }) => ({ ref: `${goal}/${member}`, ...entry }))));
}
