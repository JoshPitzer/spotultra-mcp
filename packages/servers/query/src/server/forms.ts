import type { JsonObject } from "@spotultra/server-core";
import { errors, queryError } from "../shared/errors.js";
import { serverConfig } from "./config.js";

const { run, run_only: runOnly, read, reply } = serverConfig.forms;
const aliases: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map(Object.entries(serverConfig.forms.aliases).map(([name, values]) => [name, new Map(Object.entries(values))]));

export function canonical(request: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(request).map(([name, value]) => {
    const known = aliases.get(name);
    if (known === undefined || typeof value !== "string") return [name, value];
    const given = value.toLowerCase();
    return [name, known.get(given) ?? given];
  }));
}

export function readsResult(request: JsonObject): boolean {
  const given = (name: string): boolean => request[name] !== undefined;
  if (given(read)) {
    const conflicting = [...run, ...runOnly].filter(given);
    if (conflicting.length > 0) throw queryError(errors.form_invalid, [], { [reply.conflicting]: [read, ...conflicting] });
    return true;
  }
  const missing = run.filter((name) => !given(name));
  if (missing.length > 0) throw queryError(errors.form_invalid, [], { [reply.missing]: missing });
  return false;
}
