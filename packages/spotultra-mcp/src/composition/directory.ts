import { resolve } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import { readJson } from "../configuration/json.js";
import type { ApplicationConfiguration } from "../configuration/types.js";

function serverList(value: unknown): value is JsonObject[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === "object" && entry !== null && !Array.isArray(entry)
    && typeof (entry as JsonObject).server_id === "string"
    && Array.isArray((entry as JsonObject).tools) && ((entry as JsonObject).tools as unknown[]).every((tool) => typeof tool === "string"));
}

export function serverDirectory(configuration: ApplicationConfiguration): () => Promise<readonly JsonObject[] | undefined> {
  const { corpus, package: shipped, listed } = configuration.settings.server_directory;
  return async () => {
    const root = configuration.corpus_root;
    if (root === undefined && corpus.length > 0) return undefined;
    const files = [...corpus.map((path) => resolve(root!, path)), ...shipped.map((path) => resolve(configuration.package_root, path))];
    try {
      const lists = await Promise.all(files.map((file) => readJson(file)));
      return lists.every(serverList) ? lists.flat().filter(({ server_id: id }) => !configuration.profile.disabled_servers?.includes(id as string)).map((entry) => Object.fromEntries(Object.entries(entry).filter(([field]) => listed.includes(field)))) : undefined;
    } catch {
      return undefined;
    }
  };
}
