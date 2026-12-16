import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "@spotultra/server-core";
import { layoutConfig } from "../layout/config.js";
import type { DownloadedArtifactReader } from "./artifacts.js";
import { errors, refuse } from "../shared/errors.js";
import { operationsConfig } from "./config.js";

const { executor: outcomes } = operationsConfig;
const encoding = layoutConfig.encoding as BufferEncoding;

async function json(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, encoding));
}

export function createDownloadedArtifactReader(): DownloadedArtifactReader {
  return {
    async bytes(document) {
      const download = document.download;
      return isObject(download) && typeof download.path === "string" ? readFile(download.path) : undefined;
    },
    async body(document, collection) {
      const download = document.download;
      const response = document.response;
      if (isObject(download) && typeof download.path === "string") {
        const pages = download[outcomes.download_files];
        if (Array.isArray(pages)) {
          if (!collection) refuse(errors.response_policy_invalid);
          const items: unknown[] = [];
          for (const page of pages) {
            if (typeof page !== "string") continue;
            const value = await json(join(download.path, page));
            if (isObject(value) && Array.isArray(value[collection])) items.push(...value[collection] as unknown[]);
          }
          return { [collection]: items };
        }
        return json(download.path);
      }
      return isObject(response) ? response.data : undefined;
    },
  };
}
