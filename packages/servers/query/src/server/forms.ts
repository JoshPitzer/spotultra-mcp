import type { JsonObject } from "@spotultra/server-core";
import { errors, queryError } from "../shared/errors.js";
import { serverConfig } from "./config.js";

const { run, run_only: runOnly, read, reply } = serverConfig.forms;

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
