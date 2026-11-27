import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { contractOf, liveOperations } from "./support/generate.mjs";

const runtime = JSON.parse(readFileSync(new URL("../../../spotultra-mcp/config/runtime.json", import.meta.url), "utf8"));
const serversFolder = new URL("../../", import.meta.url);
const servers = readdirSync(serversFolder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const toolsOf = (server) => JSON.parse(readFileSync(new URL(`${server}/config/tools.json`, serversFolder), "utf8")).tools;
const accepted = JSON.parse(readFileSync(new URL("./fixtures/spooled-checks.json", import.meta.url), "utf8"));
const { threshold_bytes: threshold, check_max_bytes: ceiling } = runtime.stdio.spool;
const utf16UnitBytes = 3;
const codePointBytes = 4;

function strategy(maxBytes) {
  if (maxBytes !== undefined && maxBytes <= threshold) return "unreachable";
  if (maxBytes !== undefined && maxBytes <= ceiling) return "bounded";
  return "unavailable_above_ceiling";
}

function kinds(node) {
  return [...node.pattern === undefined ? [] : [`pattern:${node.pattern}`], ...node.format === undefined ? [] : [`format:${node.format}`]];
}

function contractSites(id, descriptor, address, found) {
  if (descriptor === undefined || descriptor === null) return;
  if (descriptor.type === "string" && descriptor.format !== "binary") {
    const maxBytes = descriptor.max_length === undefined ? undefined : descriptor.max_length * utf16UnitBytes;
    for (const kind of kinds(descriptor)) found.push({ site: `${id} ${address}`, kind, strategy: strategy(maxBytes) });
  }
  for (const member of descriptor.members ?? []) contractSites(id, member, `${address}.${member.name}`, found);
  if (descriptor.items !== undefined) contractSites(id, descriptor.items, `${address}[]`, found);
}

function schemaSites(tool, schema, address, found) {
  if (schema === null || typeof schema !== "object") return;
  if (Array.isArray(schema)) { schema.forEach((entry, index) => schemaSites(tool, entry, `${address}/${index}`, found)); return; }
  if (typeof schema.pattern === "string" || typeof schema.format === "string") {
    const maxBytes = typeof schema.maxLength === "number" ? schema.maxLength * codePointBytes : undefined;
    for (const kind of kinds(schema)) found.push({ site: `${tool} ${address}`, kind, strategy: strategy(maxBytes) });
  }
  for (const [name, entry] of Object.entries(schema)) if (name !== "pattern" && name !== "format" && name !== "enum" && name !== "const") schemaSites(tool, entry, `${address}/${name}`, found);
}

function unavailableKinds(sites) {
  const grouped = new Map();
  for (const entry of sites.filter((site) => site.strategy === "unavailable_above_ceiling")) grouped.set(entry.kind, [...grouped.get(entry.kind) ?? [], entry.site]);
  return grouped;
}

test("every pattern or format on a request-body text of a live operation is unreachable by the spool, checked within the ceiling, or a reviewed kind that a valid value can carry past the ceiling", () => {
  const sites = [];
  for (const id of liveOperations) {
    const body = contractOf(id).body;
    if (body === undefined || body === null) continue;
    if (body.root?.type === "string") contractSites(id, body.root, "body:$root", sites);
    for (const member of body.members ?? []) contractSites(id, member, `body:${member.name}`, sites);
  }
  assert.ok(sites.length > 0);
  const reachable = unavailableKinds(sites);
  const missing = [...reachable.keys()].filter((kind) => accepted.contract[kind] === undefined);
  assert.deepEqual(missing, [], `kinds a valid value can carry past the ceiling with no reviewed reason: ${missing.map((kind) => `${kind} at ${reachable.get(kind).slice(0, 3).join(", ")}`).join("; ")}`);
  assert.deepEqual(Object.keys(accepted.contract).filter((kind) => !reachable.has(kind)), [], "a reviewed kind no longer occurs past the ceiling");
});

test("every pattern or format in the tool schemas of every authored server is unreachable by the spool, checked within the ceiling, or a reviewed kind that a valid value can carry past the ceiling", () => {
  const sites = [];
  assert.ok(servers.length > 1);
  for (const server of servers) for (const tool of toolsOf(server)) schemaSites(`${server} ${tool.name}`, tool.input_schema, "", sites);
  assert.ok(sites.length > 0);
  const reachable = unavailableKinds(sites);
  const missing = [...reachable.keys()].filter((kind) => accepted.tools[kind] === undefined);
  assert.deepEqual(missing, [], `kinds a valid value can carry past the ceiling with no reviewed reason: ${missing.map((kind) => `${kind} at ${reachable.get(kind).slice(0, 3).join(", ")}`).join("; ")}`);
  assert.deepEqual(Object.keys(accepted.tools).filter((kind) => !reachable.has(kind)), [], "a reviewed kind no longer occurs past the ceiling");
});
