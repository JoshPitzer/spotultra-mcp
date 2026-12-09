import { randomUUID } from "node:crypto";
import type { LifecycleResponse } from "../../../lifecycle/index.js";
import type { DownloadedFile } from "../../../ports/index.js";
import type { PagedInventory } from "../../paged-inventory.js";
import { executorConfig } from "../config.js";
import type { ExecutorParts, SendPlan } from "../parts.js";
import { held, unreadableBody, write } from "./capture.js";
import { inline, scanCollection } from "./saved.js";

const { page_filename: pageFilename, page_placeholder: pagePlaceholder } = executorConfig.downloads;

export interface Pager {
  readonly files: DownloadedFile[];
  page(response: LifecycleResponse, number: number): Promise<LifecycleResponse>;
}

export function createPager(parts: ExecutorParts, plan: SendPlan, signal?: AbortSignal, inventory?: PagedInventory): Pager {
  const folder = randomUUID();
  const files: DownloadedFile[] = [];
  async function page(response: LifecycleResponse, number: number): Promise<LifecycleResponse> {
    const stream = response.body instanceof ReadableStream ? response.body : inventory?.status === response.status ? held(response) : undefined;
    if (!stream) return response;
    const file = await write(parts, plan, { ...response, body: stream }, [pageFilename.replace(pagePlaceholder, String(number))], folder, signal);
    const body = inventory?.status === response.status
      ? await inventory.preview((visit) => scanCollection(parts, file, inventory.collection, visit, signal))
      : await inline(parts, file, signal);
    if (body === undefined) throw unreadableBody(response, file);
    files.push(file);
    return { ...response, body };
  }
  return { files, page };
}

