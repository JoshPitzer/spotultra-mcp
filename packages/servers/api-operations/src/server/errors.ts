import { ApiOperationsError, isObject, type JsonObject } from "@spotultra/server-core";
import { runsConfig } from "../runs/config.js";
import { serverConfig } from "./config.js";

const { members } = runsConfig;

export function apiOperationsErrorResult(error: unknown): JsonObject {
  const known = error instanceof ApiOperationsError ? error : serverConfig.errors.unavailable;
  const details = error instanceof ApiOperationsError ? error.details : undefined;
  const { [serverConfig.result.reply]: reply, ...named } = details ?? {};
  return { [members.sections.error]: { [members.error.code]: known.code, [members.error.message]: known.message, ...named }, ...(isObject(reply) ? reply : {}) };
}
