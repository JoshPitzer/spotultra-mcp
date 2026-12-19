import type { JsonObject } from "@spotultra/server-core";

export interface DownloadedArtifactReader {
  bytes(document: JsonObject): Promise<Buffer | undefined>;
  body(document: JsonObject, collection?: string): Promise<unknown>;
}

