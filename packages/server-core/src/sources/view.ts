import type { JsonObject, JsonValue } from "../shared/json.js";
import { sourcesConfig } from "./config.js";
import { KEYS } from "./shape.js";
import { isLoaded, type ValueSourceLayer } from "./types.js";

const { statuses } = sourcesConfig;

export function valueSourceView(layer: ValueSourceLayer, id: string, problem?: string, mark: (member: string) => JsonObject = () => ({})): JsonObject {
  if (layer.status === statuses.unavailable) return { status: statuses.unavailable, code: layer.code ?? sourcesConfig.errors.unavailable.code, reason: layer.reason ?? "" };
  const entry = layer.operation(id);
  if (!isLoaded(entry)) return { status: statuses.unavailable, code: sourcesConfig.errors.operation.code, reason: entry?.problem ?? "" };
  if (problem !== undefined) return { status: statuses.unavailable, code: sourcesConfig.errors.operation.code, reason: problem };
  const document = entry.document;
  const members = document[KEYS.members];
  const lists = document[KEYS.lists];
  const choices = document[KEYS.choices];
  const refusals = document[KEYS.service_refusals];
  return {
    status: statuses.available,
    rules_file: layer.rules_file ?? "",
    file: entry.file,
    sha256: entry.sha256,
    members: members.map((entry) => ({ ...entry, ...mark(entry[KEYS.member]) })) as unknown as JsonValue,
    ...(lists === undefined ? {} : { lists: lists as unknown as JsonValue }),
    ...(choices === undefined ? {} : { choices: choices as unknown as JsonValue }),
    ...(refusals === undefined ? {} : { service_refusals: refusals as unknown as JsonValue }),
  };
}

export function valueSourceLayerView(layer: ValueSourceLayer): JsonObject {
  return {
    status: layer.status,
    ...(layer.code === undefined ? {} : { code: layer.code }),
    ...(layer.reason === undefined ? {} : { reason: layer.reason }),
    ...(layer.failures.length ? { failures: layer.failures.slice(0, sourcesConfig.layout.max_reported_failures).map((failure) => ({ id: failure.id, problem: failure.problem })), failure_count: layer.failures.length } : {}),
  };
}
