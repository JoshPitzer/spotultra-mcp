import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import { selectionKey } from "./selection.js";
import type { AccountSelection, AuthenticationIdentity } from "./types.js";

export type OptionalGrants = Readonly<Record<string, readonly string[]>>;

function absent(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function isGrants(value: unknown): value is { readonly selection: string; readonly resources: Record<string, string[]> } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const resources = record.resources;
  return typeof record.selection === "string" && resources !== null && typeof resources === "object" && !Array.isArray(resources)
    && Object.values(resources).every((scopes) => Array.isArray(scopes) && scopes.every((scope) => typeof scope === "string"));
}

export async function readGrants(identity: AuthenticationIdentity, selection: AccountSelection, maxBytes: number): Promise<OptionalGrants> {
  try {
    const info = await lstat(identity.grantsPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) return {};
    const value: unknown = JSON.parse((await readFile(identity.grantsPath)).toString("utf8"));
    return isGrants(value) && value.selection === selectionKey(selection) ? value.resources : {};
  } catch (error) {
    if (absent(error) || error instanceof SyntaxError) return {};
    throw new GatewayError("auth_selection_unavailable", "The saved record of optional sign-ins could not be read.");
  }
}

export async function writeGrants(identity: AuthenticationIdentity, selection: AccountSelection, resources: OptionalGrants): Promise<void> {
  await mkdir(identity.directory, { recursive: true, mode: 0o700 });
  const temporary = join(identity.directory, `${randomUUID()}.tmp`);
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify({ selection: selectionKey(selection), resources }), "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, identity.grantsPath);
  } catch {
    await unlink(temporary).catch(() => undefined);
    throw new GatewayError("auth_selection_unavailable", "The record of optional sign-ins could not be saved.");
  }
}

export async function removeGrants(identity: AuthenticationIdentity): Promise<void> {
  try {
    await unlink(identity.grantsPath);
  } catch (error) {
    if (!absent(error)) throw new GatewayError("auth_selection_unavailable", "The saved record of optional sign-ins could not be removed.");
  }
}
