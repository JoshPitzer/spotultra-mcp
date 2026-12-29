import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { OperationExecutorInput } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { refuse } from "../shared/errors.js";
import { isObject } from "../shared/json.js";
import { storageConfig } from "./config.js";
import { missing } from "./files.js";

type CredentialBindings = NonNullable<OperationExecutorInput["bindings"]>;

const { bindings, errors } = storageConfig;
const encodings: readonly string[] = bindings.encodings;

async function document(userRoot: string): Promise<unknown> {
  try { return JSON.parse(await readFile(join(userRoot, bindings.file), shared.text.encoding as BufferEncoding)); }
  catch (error) {
    if (missing(error)) return undefined;
    refuse(errors.bindings_invalid);
  }
}

export async function readCredentialBindings(userRoot: string): Promise<CredentialBindings> {
  const parsed = await document(userRoot);
  const configured = new Map<string, { readonly environment: string; readonly encoding: BufferEncoding }>();
  if (parsed !== undefined) {
    if (!isObject(parsed) || !isObject(parsed.bindings)) refuse(errors.bindings_invalid);
    for (const [name, value] of Object.entries(parsed.bindings)) {
      if (!isObject(value) || typeof value.environment !== "string" || typeof value.encoding !== "string" || !encodings.includes(value.encoding)) refuse(errors.bindings_invalid);
      configured.set(name, { environment: value.environment, encoding: value.encoding as BufferEncoding });
    }
  }
  return Object.freeze({
    resolve(name: string): Uint8Array | null {
      const entry = configured.get(name);
      const value = entry === undefined ? undefined : process.env[entry.environment];
      if (entry === undefined || !value) return null;
      const bytes = Buffer.from(value, entry.encoding);
      if (entry.encoding === shared.text.base64 && bytes.toString(entry.encoding) !== value) return null;
      return bytes;
    },
  });
}
