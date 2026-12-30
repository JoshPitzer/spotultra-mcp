const nothing = () => undefined;
const none = () => [];
const never = () => false;

export function planningForm(given) {
  return {
    slot_keys: new Set(), server_keys: new Set(), fixed_values: new Map(), required_groups: [], member_groups: [], accepted_only: false, selectable: [],
    need: nothing, violations: none, itemViolations: none, elementViolations: none, taken: nothing, secret: never, secretInput: nothing,
    longText: never, takesArray: never, fileBytes: never, fit: (_member, value) => ({ value }), standIn: nothing, credential: nothing,
    credentialInstruction: nothing, sqlToken: nothing, instruction: nothing, deprecated: nothing, scopeDepth: () => 0, scope: nothing, declaredScope: nothing,
    ...given,
  };
}
