import { contractOf, enumOf, guid, liveOperations, setDotted } from "./generate.mjs";
import { json } from "./fixtures.mjs";

export function pathPattern(template) {
  return new RegExp(`^${template.split(/(\{[^}]+\})/u).map((piece) => /^\{[^}]+\}$/u.test(piece) ? "[^/]+" : piece.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("")}$`, "u");
}

const routes = liveOperations.map((id) => {
  const contract = contractOf(id);
  return { id, contract, pattern: pathPattern(contract.path), literals: contract.path.split("/").filter((segment) => !segment.startsWith("{")).length };
});

const directories = { Fabric: "fabric", PowerBI: "power-bi", OneLake: "onelake", Graph: "microsoft-graph" };
const settled = new Map(liveOperations.flatMap((id) => contractOf(id).response.variants.flatMap((variant) => {
  const lifecycle = variant.lifecycle;
  const reads = lifecycle.read ? [lifecycle.read] : lifecycle.reads ?? [];
  return reads.filter((read) => read.completion !== undefined).map((read) => [`${directories[read.plane]}/${read.spotultra_id}`, read.completion]);
})));

function memberValue(member, index, path) {
  if (member.enum_ref !== undefined) return enumOf(member.enum_ref)[0];
  switch (member.type) {
    case "boolean": return true;
    case "integer": case "number": return index + 1;
    case "array": return [0, 1].map((at) => memberValue(member.items ?? { type: "string" }, at, path));
    case "object": return member.members ? objectOf(member.members, index, path) : {};
    default:
      if (member.format === "uuid" || /(^id$|Id$|ID$)/u.test(path)) return guid(index + 1);
      if (member.format === "date-time") return `2026-01-0${index + 1}T10:00:00Z`;
      if (member.format === "date") return `2026-01-0${index + 1}`;
      if (member.format === "uri") return `https://example.com/${index + 1}`;
      return `${path} ${index + 1}`;
  }
}

function objectOf(members, index, prefix = "") {
  const output = {};
  for (const member of members) setDotted(output, member.name, memberValue(member, index, member.name.split(".").at(-1)));
  return output;
}

function bodyOf(variant, whole, page = 0) {
  if (variant.root?.type !== "object") return undefined;
  const paging = variant.pagination ?? {};
  const skipped = new Set([paging.continuation_uri_path, paging.continuation_token_path].filter(Boolean));
  const body = objectOf((variant.members ?? []).filter((member) => !skipped.has(member.name) && (whole || member.always_present === true)), 0);
  if (page > 0 && paging.collection_path !== undefined && Array.isArray(body[paging.collection_path])) {
    const records = (variant.members ?? []).find((member) => member.name === paging.collection_path);
    body[paging.collection_path] = [0, 1].map((at) => objectOf(records.items.members, page * 2 + at));
  }
  return body;
}

export function answerBody(contract, status) {
  const variant = contract.response.variants.find((candidate) => candidate.status === status);
  return variant === undefined ? undefined : bodyOf(variant, true);
}

function variantFor(contract, prefer = [200, 201, 204, 206, 202]) {
  const statuses = contract.response.variants.map((variant) => variant.status);
  const status = prefer.find((candidate) => statuses.includes(candidate));
  return contract.response.variants.find((variant) => variant.status === status);
}

const operators = {
  equals: (given, value) => given === String(value),
  present: (given) => given !== null,
  absent: (given) => given === null,
};

function unmetConditions(contract, query) {
  return (contract.selector?.conditions ?? []).filter(({ location, name, operator, value }) => location === "query" && !operators[operator](query.get(name), value)).length;
}

export function routeFor(method, url) {
  const target = new URL(url);
  const found = routes.filter((route) => route.contract.method === method && route.contract.host === target.host && route.pattern.test(decodeURIComponent(target.pathname)));
  return found.sort((left, right) => right.literals - left.literals || unmetConditions(left.contract, target.searchParams) - unmetConditions(right.contract, target.searchParams))[0];
}

export function fakeService(calls = [], options = {}) {
  return async (url, init) => {
    const target = new URL(url);
    const route = routeFor(init.method, url);
    const call = { method: init.method, host: target.host, path: target.pathname, query: Object.fromEntries(target.searchParams), id: route?.id, body: typeof init.body === "string" ? init.body : undefined };
    calls.push(call);
    const override = options.answer?.(call, route);
    if (override !== undefined) return override;
    if (route === undefined) return json({ error: { code: "NoSuchRoute", message: target.pathname } }, 404);
    if (init.method === "GET" && target.searchParams.has("$skip") && Number(target.searchParams.get("$skip")) > 0) return json({ value: [] });
    const variant = variantFor(route.contract, init.method === "GET" ? [200, 206, 202] : options.prefer);
    if (variant === undefined || variant.root?.type === "binary") return json({ error: { code: "NotGenerated" } }, 501);
    const whole = init.method === "GET" || route.contract.effect === "read";
    const token = variant.pagination?.token_query_parameter;
    if (options.pages === true && init.method === "GET" && token !== undefined && variant.pagination.continuation_token_path !== undefined) {
      if (target.searchParams.has(token)) return json(bodyOf(variant, whole, 1), variant.status);
      const next = new URL(url);
      next.searchParams.set(token, "next");
      return json({ ...bodyOf(variant, whole), [variant.pagination.continuation_token_path]: "next", ...(variant.pagination.continuation_uri_path === undefined ? {} : { [variant.pagination.continuation_uri_path]: next.href }) }, variant.status);
    }
    const completion = options.settle === true && init.method === "GET" ? settled.get(route.id) : undefined;
    if (completion !== undefined) {
      const done = route.contract.response.variants.find((candidate) => candidate.status === 200) ?? variant;
      const body = bodyOf(done, whole) ?? {};
      setDotted(body, completion.path.slice("response:".length), completion.succeeded_values[0]);
      return json(body, done.status);
    }
    return json(bodyOf(variant, whole), variant.status);
  };
}
