import { readFileSync } from "node:fs";
import { operationHandlers } from "../../dist/src/server/operations.js";

const limits = JSON.parse(readFileSync(new URL("../../config/planning/limits.json", import.meta.url), "utf8"));

export async function* expandedChunks(api, request, key, members) {
  for (let start = 0; start < members.length; start += limits.max_expand) {
    const chunk = members.slice(start, start + limits.max_expand);
    yield { chunk, view: await operationHandlers.operation_plan(api, { ...request, expand: chunk.map((child) => ({ list: key, child })) }) };
  }
}
