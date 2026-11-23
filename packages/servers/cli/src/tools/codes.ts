import { isObject } from "@spotultra/server-core";
import { toolsConfig } from "./config.js";

const settings = toolsConfig.codes;

function document(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function detailCode(entry: unknown): string | undefined {
  if (!isObject(entry) || entry[settings.code_member] !== settings.analysis_services_code) return undefined;
  const detail = entry[settings.detail_member];
  return isObject(detail) ? text(detail[settings.value_member]) : undefined;
}

function analysisServicesCode(value: unknown): string | undefined {
  const members = Array.isArray(value) ? value : isObject(value) ? Object.values(value) : [];
  const details = isObject(value) ? value[settings.details_member] : undefined;
  const carried = Array.isArray(details) ? details.map(detailCode).find((code) => code !== undefined) : undefined;
  return carried ?? members.map(analysisServicesCode).find((code) => code !== undefined);
}

function memberAt(value: unknown, path: readonly string[]): string | undefined {
  const found = path.reduce<unknown>((current, segment) => (isObject(current) ? current[segment] : undefined), value);
  return text(found);
}

export function errorCode(value: unknown, members: readonly (readonly string[])[]): string | null {
  const parsed = document(value);
  return analysisServicesCode(parsed) ?? members.map((path) => memberAt(parsed, path)).find((code) => code !== undefined) ?? null;
}
