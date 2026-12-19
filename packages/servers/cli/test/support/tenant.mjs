import { json } from "../../../../../test/support/http-response.mjs";

function routeOf(id, contractOf) {
  const contract = contractOf(id);
  const capture = piece => contract.transport?.path_encoding?.[piece.slice(1, -1)] === "segments" ? "(.+)" : "([^/]+)";
  const pattern = new RegExp(`^${contract.path.split(/(\{[^}]+\})/u).map((piece) => /^\{[^}]+\}$/u.test(piece) ? capture(piece) : piece.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("")}$`, "u");
  return { id, method: contract.method, pattern };
}

export function tenant(handlers, contractOf) {
  const routes = Object.keys(handlers).map((id) => routeOf(id, contractOf)).sort((left, right) => right.pattern.source.length - left.pattern.source.length);
  const calls = [];
  const fetch = async (url, init = {}) => {
    const address = new URL(String(url));
    const route = routes.find((candidate) => candidate.method === init.method && candidate.pattern.test(address.pathname));
    let body;
    if (init.body !== undefined && init.body !== null) {
      if (typeof init.body === "string" || init.body instanceof Uint8Array) body = Buffer.from(init.body).toString();
      else { let text = ""; for await (const piece of init.body) text += Buffer.from(piece).toString(); body = text; }
    }
    const call = { id: route?.id, method: init.method, path: address.pathname, query: Object.fromEntries(address.searchParams), body: body === undefined || body === "" ? undefined : JSON.parse(body) };
    calls.push(call);
    if (route === undefined) return json({ error: { code: "NotStubbed", message: `${init.method} ${address.pathname}` } }, 404);
    return handlers[route.id](call, address.pathname.match(route.pattern).slice(1));
  };
  return { fetch, calls, of: (id) => calls.filter((call) => call.id === id) };
}
