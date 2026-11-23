import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { authenticationConfig } from "./config.js";
import { refusal } from "./errors.js";
import { selectionKey } from "./selection.js";
import type { AccountSelection, AuthenticationIdentity } from "./types.js";

export type OptionalGrants = Readonly<Record<string, readonly string[]>>;

interface GrantsRecord {
  readonly selection: string;
  readonly resources: OptionalGrants;
}

const { errors, files } = authenticationConfig;

function absent(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === files.missing_error;
}

function isGrants(value: unknown): value is GrantsRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Partial<Record<keyof GrantsRecord, unknown>>;
  const resources = record.resources;
  return typeof record.selection === "string" && resources !== null && typeof resources === "object" && !Array.isArray(resources)
    && Object.values(resources).every((scopes) => Array.isArray(scopes) && scopes.every((scope) => typeof scope === "string"));
}

export async function readGrants(identity: AuthenticationIdentity, selection: AccountSelection, maxBytes: number): Promise<OptionalGrants> {
  try {
    const info = await lstat(identity.grantsPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) return {};
    const value: unknown = JSON.parse((await readFile(identity.grantsPath)).toString(files.encoding as BufferEncoding));
    return isGrants(value) && value.selection === selectionKey(selection) ? value.resources : {};
  } catch (error) {
    if (absent(error) || error instanceof SyntaxError) return {};
    throw refusal(errors.grants_unreadable);
  }
}

export async function writeGrants(identity: AuthenticationIdentity, selection: AccountSelection, resources: OptionalGrants): Promise<void> {
  await mkdir(identity.directory, { recursive: true, mode: files.directory_mode });
  const temporary = join(identity.directory, `${randomUUID()}${files.temporary_suffix}`);
  try {
    const file = await open(temporary, files.write_flag, files.file_mode);
    try {
      const record: GrantsRecord = { selection: selectionKey(selection), resources };
      await file.writeFile(JSON.stringify(record), files.encoding as BufferEncoding);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, identity.grantsPath);
  } catch {
    await unlink(temporary).catch(() => undefined);
    throw refusal(errors.grants_unsaved);
  }
}

export async function removeGrants(identity: AuthenticationIdentity): Promise<void> {
  try {
    await unlink(identity.grantsPath);
  } catch (error) {
    if (!absent(error)) throw refusal(errors.grants_unremovable);
  }
}
