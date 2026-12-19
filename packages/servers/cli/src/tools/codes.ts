import { isObject } from "@spotultra/server-core";
import type { DiagnosticPolicy } from "../operations/diagnostic-policy.js";

function document(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function detailCode(entry: unknown, settings: DiagnosticPolicy): string | undefined {
  if (!isObject(entry) || entry[settings.code_member] !== settings.analysis_services_code) return undefined;
  const detail = entry[settings.detail_member];
  return isObject(detail) ? text(detail[settings.value_member]) : undefined;
}

function analysisServicesCode(value: unknown, settings: DiagnosticPolicy): string | undefined {
  const members = Array.isArray(value) ? value : isObject(value) ? Object.values(value) : [];
  const details = isObject(value) ? value[settings.details_member] : undefined;
  const carried = Array.isArray(details) ? details.map(entry => detailCode(entry, settings)).find((code) => code !== undefined) : undefined;
  return carried ?? members.map(member => analysisServicesCode(member, settings)).find((code) => code !== undefined);
}

function memberAt(value: unknown, path: readonly string[]): string | undefined {
  const found = path.reduce<unknown>((current, segment) => (isObject(current) ? current[segment] : undefined), value);
  return text(found);
}

export function errorCode(value: unknown, members: readonly (readonly string[])[], settings: DiagnosticPolicy): string | null {
  const parsed = document(value);
  return analysisServicesCode(parsed, settings) ?? members.map((path) => memberAt(parsed, path)).find((code) => code !== undefined) ?? null;
}
