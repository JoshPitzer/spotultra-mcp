import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createCliRuntime, createCliServer } from "../../dist/src/index.js";

const settings = JSON.parse(readFileSync(new URL("./settings.json", import.meta.url), "utf8"));
export const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, import.meta.url));
if (!existsSync(join(corpusRoot, "index.json"))) throw new Error(settings.missing.replace("{path}", corpusRoot).replace("{variable}", settings.corpus_environment_variable));

export const tools = JSON.parse(readFileSync(new URL("../../config/tools.json", import.meta.url), "utf8")).tools;
export const errors = JSON.parse(readFileSync(new URL("../../config/shared/errors.json", import.meta.url), "utf8"));
export const layout = JSON.parse(readFileSync(new URL("../../config/layout/layout.json", import.meta.url), "utf8"));
export const work = JSON.parse(readFileSync(new URL("../../config/work/steps.json", import.meta.url), "utf8"));
export const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
export const sleep = async () => {};
export const guid = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

const contracts = new Map();
const enums = new Map();

export function contractOf(id) {
  if (!contracts.has(id)) contracts.set(id, JSON.parse(readFileSync(join(corpusRoot, id, "operation-contract", "operation-contract.json"), "utf8")));
  return contracts.get(id);
}

function enumOf(ref) {
  if (!enums.has(ref)) enums.set(ref, JSON.parse(readFileSync(join(corpusRoot, "enum", String(ref), "enum.json"), "utf8")).values);
  return enums.get(ref);
}

function sample(member, index) {
  if (member.enum_ref !== undefined) return enumOf(member.enum_ref)[0];
  switch (member.type) {
    case "boolean": return true;
    case "integer": case "number": return index + 1;
    case "array": return [];
    case "object": return {};
    default:
      if (member.format === "uuid") return guid(900 + index);
      if (member.format === "date-time") return "2026-01-01T10:00:00Z";
      return `${member.name} ${index}`;
  }
}

function setDotted(target, name, value) {
  const parts = name.split(".");
  let at = target;
  for (const part of parts.slice(0, -1)) at = at[part] ??= {};
  at[parts.at(-1)] = value;
}

function merge(base, extra) {
  if (Array.isArray(extra) || extra === null || typeof extra !== "object") return extra;
  const out = { ...(base ?? {}) };
  for (const [key, value] of Object.entries(extra)) out[key] = merge(out[key], value);
  return out;
}

export function bodyOf(id, status, extra = {}) {
  const variant = contractOf(id).response.variants.find((candidate) => candidate.status === status);
  const body = {};
  for (const [index, member] of (variant?.members ?? []).entries()) if (member.always_present === true) setDotted(body, member.name, sample(member, index));
  return merge(body, extra);
}

export function json(body, status = 200, headers = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers } });
}

function routeOf(id) {
  const contract = contractOf(id);
  const pattern = new RegExp(`^${contract.path.split(/(\{[^}]+\})/u).map((piece) => /^\{[^}]+\}$/u.test(piece) ? "([^/]+)" : piece.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("")}$`, "u");
  return { id, method: contract.method, pattern };
}

export function tenant(handlers) {
  const routes = Object.keys(handlers).map(routeOf).sort((left, right) => right.pattern.source.length - left.pattern.source.length);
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

export async function dataFolder(t) {
  const root = await mkdtemp(join(tmpdir(), "spotultra-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const catalog = join(root, "catalog");
  const downloads = join(root, "downloads", "cli");
  await mkdir(catalog, { recursive: true });
  return { root, catalog, downloads };
}

export async function server(t, fake, folder, redact = (value) => value) {
  const data = folder ?? await dataFolder(t);
  const runtime = await createCliRuntime({ corpus_root: corpusRoot, catalog_root: data.catalog, downloads_root: data.downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, redact, fetch: fake.fetch, sleep });
  const client = new Client({ name: "cli-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcp = createCliServer(runtime);
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await runtime.environment.registry.idle(); await runtime.close(); });
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    return JSON.parse(result.content[0].text);
  };
  const settle = async (reply, args) => {
    let current = reply;
    for (let attempt = 0; attempt < 200 && current.status === "running"; attempt += 1) {
      await runtime.environment.registry.idle();
      current = await call(current.status_tool, { subject: args.subject, run_id: current.run_id, step: current.step });
    }
    return current;
  };
  return { data, runtime, client, call, settle };
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

export async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

export async function writePayload(folder, files, listed) {
  await mkdir(folder, { recursive: true });
  const parts = [];
  for (const [index, [path, content]] of Object.entries(files).entries()) {
    const file = String(index + 1).padStart(4, "0") + extname(path);
    await writeFile(join(folder, file), Buffer.isBuffer(content) ? content : JSON.stringify(content));
    parts.push({ path, file });
  }
  await writeFile(join(folder, "parts.json"), JSON.stringify(listed ?? { parts }));
}

export function project(kind = "semantic-models", number = 1) {
  return { kind: "project", project_kind: kind, project: guid(number) };
}

export function projectWork(data, subject) {
  return join(data.catalog, "projects", subject.project_kind, subject.project, ".spotultra");
}

export function projectAnswers(data, subject) {
  return join(data.downloads, "project", subject.project_kind, subject.project);
}
