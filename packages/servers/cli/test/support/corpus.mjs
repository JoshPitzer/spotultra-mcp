import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { guid } from "./ids.mjs";

const settings = JSON.parse(readFileSync(new URL("./settings.json", import.meta.url), "utf8"));
export const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, import.meta.url));
if (!existsSync(join(corpusRoot, "index.json"))) throw new Error(settings.missing.replace("{path}", corpusRoot).replace("{variable}", settings.corpus_environment_variable));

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
