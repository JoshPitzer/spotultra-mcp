import { resolved } from "./resolved.mjs";

export function contract(id, method, path, concurrency = null, absent = undefined) {
  return { plane: "Fabric", spotultraId: id, method, path, concurrency, responseVariants: [{ status: 200, lifecycle: { kind: "terminal" } }], ...(absent ? { absentResponses: absent } : {}) };
}

export function guardedWrite(shape, etag, answer, absent) {
  const policy = { kind: "etag", read: { plane: "Fabric", spotultraId: shape.read.id, bindings: shape.read.bindings, etag }, apply: { location: "header", name: "If-Match" } };
  const operations = new Map([
    [shape.read.id, resolved(contract(shape.read.id, "GET", shape.read.path, null, absent))],
    [shape.write.id, resolved(contract(shape.write.id, shape.write.method, shape.write.path, policy))],
  ]);
  const resolver = { load: async (_provider, id) => operations.get(id), providerForPlane: (plane) => plane.toLowerCase() };
  const sent = [];
  const dispatch = async (request) => { sent.push(request); return answer; };
  return { operation: operations.get(shape.write.id), operations, resolver, sent, dispatch };
}
