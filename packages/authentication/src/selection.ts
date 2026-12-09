import { lstat, readFile, unlink } from "node:fs/promises";
import { GatewayError } from "@spotultra/gateway-core";
import { authenticationConfig } from "./config.js";
import { refusal } from "./errors.js";
import { writeJson } from "./json-writer.js";
import type { AccountSelection, AuthenticationIdentity } from "./types.js";

const { errors, files } = authenticationConfig;
const selectionKeys: Readonly<Record<keyof AccountSelection, true>> = { homeAccountId: true, tenantId: true, clientId: true, authority: true, username: true };

function absent(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === files.missing_error;
}

function isSelection(value: unknown, identity: AuthenticationIdentity): value is AccountSelection {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(selectionKeys);
  return Object.keys(record).length === keys.length
    && keys.every((key) => Object.hasOwn(record, key) && typeof record[key] === "string")
    && Boolean(record.homeAccountId)
    && record.tenantId === identity.tenantId
    && record.clientId === identity.clientId
    && record.authority === identity.authority;
}

export async function readSelection(identity: AuthenticationIdentity, maxBytes: number): Promise<AccountSelection | undefined> {
  try {
    const info = await lstat(identity.selectionPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) {
      throw refusal(errors.selection_invalid);
    }
    const bytes = await readFile(identity.selectionPath);
    if (bytes.byteLength > maxBytes) throw refusal(errors.selection_too_large);
    const value: unknown = JSON.parse(bytes.toString(files.encoding as BufferEncoding));
    if (!isSelection(value, identity)) throw refusal(errors.selection_mismatch);
    return value;
  } catch (error) {
    if (absent(error)) return undefined;
    if (error instanceof GatewayError) throw error;
    throw refusal(errors.selection_unreadable);
  }
}

export async function writeSelection(identity: AuthenticationIdentity, selection: AccountSelection): Promise<void> {
  await writeJson({
    get directory() { return identity.directory; },
    get path() { return identity.selectionPath; },
  }, () => selection, files, () => refusal(errors.selection_unsaved));
}

export async function removeSelection(identity: AuthenticationIdentity): Promise<void> {
  try {
    await unlink(identity.selectionPath);
  } catch (error) {
    if (!absent(error)) throw refusal(errors.selection_unremovable);
  }
}

export function selectionKey(selection: AccountSelection): string {
  return JSON.stringify([selection.homeAccountId, selection.tenantId, selection.clientId, selection.authority]);
}
