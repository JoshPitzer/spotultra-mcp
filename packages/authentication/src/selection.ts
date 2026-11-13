import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import type { AccountSelection, AuthenticationIdentity } from "./types.js";

function absent(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function isSelection(value: unknown, identity: AuthenticationIdentity): value is AccountSelection {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = ["homeAccountId", "tenantId", "clientId", "authority", "username"];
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
      throw new GatewayError("auth_selection_invalid", "The saved account selection is invalid.");
    }
    const bytes = await readFile(identity.selectionPath);
    if (bytes.byteLength > maxBytes) throw new GatewayError("auth_selection_invalid", "The saved account selection exceeds its configured limit.");
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    if (!isSelection(value, identity)) throw new GatewayError("auth_selection_invalid", "The saved account selection does not match this authentication configuration.");
    return value;
  } catch (error) {
    if (absent(error)) return undefined;
    if (error instanceof GatewayError) throw error;
    throw new GatewayError("auth_selection_unavailable", "The saved account selection could not be read.");
  }
}

export async function writeSelection(identity: AuthenticationIdentity, selection: AccountSelection): Promise<void> {
  await mkdir(identity.directory, { recursive: true, mode: 0o700 });
  const temporary = join(identity.directory, `${randomUUID()}.tmp`);
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify(selection), "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, identity.selectionPath);
  } catch {
    await unlink(temporary).catch(() => undefined);
    throw new GatewayError("auth_selection_unavailable", "The account selection could not be saved.");
  }
}

export async function removeSelection(identity: AuthenticationIdentity): Promise<void> {
  try {
    await unlink(identity.selectionPath);
  } catch (error) {
    if (!absent(error)) throw new GatewayError("auth_selection_unavailable", "The saved account selection could not be removed.");
  }
}

export function selectionKey(selection: AccountSelection): string {
  return JSON.stringify([selection.homeAccountId, selection.tenantId, selection.clientId, selection.authority]);
}
