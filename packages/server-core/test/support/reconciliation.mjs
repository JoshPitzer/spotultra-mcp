export function reconciliationServices({ contracts, origin, provider }, answers, calls) {
  return {
    resolve: async (_plane, id) => ({ contract: contracts[id], digest: `digest-${id}`, reference: `${provider}/${id}`, locationHosts: [] }),
    compose: async (operation, values) => ({ method: operation.contract.method, url: origin + operation.contract.path.replace(/\{(\w+)\}/g, (_whole, name) => encodeURIComponent(values[`path:${name}`])), headers: {} }),
    dispatch: async (request) => { calls.push(`${request.method} ${new URL(request.url).pathname}`); return answers.shift(); },
    sleep: async () => {},
  };
}
