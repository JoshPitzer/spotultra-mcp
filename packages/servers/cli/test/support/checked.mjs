function replaced(checked, id, operation) {
  return { ...checked, resolved: new Map(checked.resolved).set(id, operation) };
}

export function withContract(checked, id, change) {
  const original = checked.resolved.get(id);
  const contract = structuredClone(original.contract);
  change(contract);
  return replaced(checked, id, { ...original, contract });
}

export function withOperation(checked, id, change) {
  const operation = structuredClone(checked.resolved.get(id));
  change(operation);
  return replaced(checked, id, operation);
}
