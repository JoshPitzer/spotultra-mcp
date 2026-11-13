import { lstat, mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { storageConfig } from "./config.js";

const { errors, files } = storageConfig;

export function refuse(error: { readonly code: string; readonly message: string }): never {
  throw new ApiOperationsError(error.code, error.message);
}

export function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === files.missing_error;
}

function exists(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === files.exists_error;
}

function storageError(error: unknown): never {
  if (error instanceof ApiOperationsError) throw error;
  refuse(errors.unavailable);
}

export function groupOrOtherAccess(mode: number): boolean {
  return (mode & files.group_other_permission_mask) !== 0;
}

export function localRoot(value: string): string {
  if (!isAbsolute(value) || resolve(value) === parse(value).root) refuse(errors.path_invalid);
  return resolve(value);
}

function nestedPath(root: string, ...segments: string[]): string {
  const path = resolve(root, ...segments);
  const nested = relative(root, path);
  if (!nested || nested === shared.paths.parent_segment || nested.startsWith(`${shared.paths.parent_segment}${sep}`) || isAbsolute(nested)) refuse(errors.path_outside);
  return path;
}

export async function checkedDirectory(path: string): Promise<void> {
  const resolved = localRoot(path);
  const base = parse(resolved).root;
  let current = base;
  for (const part of resolved.slice(base.length).split(sep)) {
    current = join(current, part);
    let status;
    try { status = await lstat(current); }
    catch (error) { storageError(error); }
    if (status.isSymbolicLink() || !status.isDirectory()) refuse(errors.path_refused);
  }
  if (await realpath(resolved) !== resolved) refuse(errors.path_unresolved);
}

async function createPrivate(resolved: string, boundary: string): Promise<void> {
  const base = parse(resolved).root;
  let current = base;
  for (const part of resolved.slice(base.length).split(sep)) {
    current = join(current, part);
    try { await mkdir(current, { mode: files.private_directory_mode }); }
    catch (error) { if (!exists(error)) throw error; }
    const status = await lstat(current);
    if (status.isSymbolicLink() || !status.isDirectory()) refuse(errors.path_refused);
    if ((current === boundary || current.startsWith(`${boundary}${sep}`)) && groupOrOtherAccess(status.mode)) refuse(errors.permissions_refused);
  }
  await checkedDirectory(resolved);
}

export async function privateDirectory(path: string, root: string): Promise<void> {
  const resolved = localRoot(path);
  const boundary = localRoot(root);
  if (resolved !== boundary) nestedPath(boundary, relative(boundary, resolved));
  try { await createPrivate(resolved, boundary); }
  catch (error) {
    if (!missing(error)) storageError(error);
    try { await createPrivate(resolved, boundary); }
    catch (retry) { storageError(retry); }
  }
}
