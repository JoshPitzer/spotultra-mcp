import type { JsonObject, JsonValue } from "../shared/json.js";
import { sourcesConfig } from "./config.js";
import { isLoaded, type ValueSourceLayer } from "./types.js";

export function valueSourceView(layer: ValueSourceLayer, id: string): JsonObject {
  if (layer.status === "unavailable") return { status: "unavailable", code: layer.code ?? sourcesConfig.errors.unavailable.code, reason: layer.reason ?? "" };
  const entry = layer.operation(id);
  if (!isLoaded(entry)) return { status: "unavailable", code: sourcesConfig.errors.operation.code, reason: entry?.problem ?? "" };
  const { members, lists, choices } = entry.document;
  return {
    status: "available",
    schema_version: entry.document.schema_version,
    rules_file: layer.rules_file ?? "",
    file: entry.file,
    sha256: entry.sha256,
    members: members as unknown as JsonValue,
    ...(lists === undefined ? {} : { lists: lists as unknown as JsonValue }),
    ...(choices === undefined ? {} : { choices: choices as unknown as JsonValue }),
  };
}

export function valueSourceLayerView(layer: ValueSourceLayer): JsonObject {
  return {
    status: layer.status,
    ...(layer.code === undefined ? {} : { code: layer.code }),
    ...(layer.reason === undefined ? {} : { reason: layer.reason }),
    ...(layer.schema_version === undefined ? {} : { schema_version: layer.schema_version }),
    ...(layer.failures.length ? { failures: layer.failures.slice(0, sourcesConfig.layout.max_reported_failures).map((failure) => ({ id: failure.id, problem: failure.problem })), failure_count: layer.failures.length } : {}),
  };
}
