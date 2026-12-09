import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { layoutConfig } from "./config.js";
import { validatePayloadParts, type PayloadReader } from "./payloads.js";

export function createPayloadReader(): PayloadReader {
  return {
    async parts(folder) {
      let listed: unknown;
      try { listed = JSON.parse(await readFile(join(folder, layoutConfig.payload_parts.manifest), layoutConfig.encoding as BufferEncoding)); }
      catch { return []; }
      return validatePayloadParts(listed);
    },
    bytes: (folder, file) => readFile(join(folder, file)),
  };
}
