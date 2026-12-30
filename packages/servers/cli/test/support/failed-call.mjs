export function failedCall(policies, identities, document) {
  let count = 0;
  const call = {
    identities,
    redact: (value) => value,
    policies: { ...policies, responses: { collection: () => undefined } },
    executor: { async send() { count += 1; return { outcome: "failed", text: JSON.stringify(document) }; } },
  };
  return { call, sent: () => count };
}
