import { constants, type Stats } from "node:fs";
import { lstat, open, rmdir, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { shared } from "../shared/config.js";
import { runningDigest } from "../shared/digest.js";
import { ApiOperationsError } from "../shared/errors.js";
import { storageConfig } from "./config.js";
import { checkedDirectory, groupOrOtherAccess, missing } from "./files.js";

const { errors, files } = storageConfig;
export const artifactCodes = errors.artifact.codes;

export function fail(code: string): never {
  throw new ApiOperationsError(code, errors.artifact.message);
}

function same(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

export async function privatePath(path: string): Promise<void> {
  await checkedDirectory(path);
  if (groupOrOtherAccess((await lstat(path)).mode)) fail(artifactCodes.permissions_refused);
}

export async function readBytes(path: string, maximum: number, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || groupOrOtherAccess(before.mode) || before.size > maximum) fail(artifactCodes.source_unavailable);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const initial = await handle.stat();
    if (!initial.isFile() || initial.dev !== before.dev || initial.ino !== before.ino || initial.size > maximum) fail(artifactCodes.source_unavailable);
    const bytes = Buffer.alloc(initial.size + 1);
    let offset = 0;
    while (offset < bytes.byteLength) {
      signal?.throwIfAborted();
      const next = await handle.read(bytes, offset, bytes.byteLength - offset, null);
      if (next.bytesRead === 0) break;
      offset += next.bytesRead;
    }
    const after = await handle.stat();
    const named = await lstat(path);
    if (offset !== initial.size || !same(after, initial) || !named.isFile() || named.isSymbolicLink() || !same(named, initial)) {
      bytes.fill(0);
      fail(shared.codes.artifact_source_changed);
    }
    signal?.throwIfAborted();
    return bytes.subarray(0, offset);
  } finally { await handle.close(); }
}

async function writeAll(handle: FileHandle, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    signal?.throwIfAborted();
    const written = await handle.write(bytes, offset, bytes.byteLength - offset, null);
    if (written.bytesWritten === 0) fail(artifactCodes.sink_failed);
    offset += written.bytesWritten;
  }
}

async function publish(path: string, fill: (handle: FileHandle) => Promise<void>, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, files.private_file_mode);
  try {
    await fill(handle);
    await handle.sync();
    signal?.throwIfAborted();
  } finally { await handle.close(); }
}

export function publishBytes(path: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
  return publish(path, (handle) => writeAll(handle, bytes, signal), signal);
}

export async function publishStream(path: string, body: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<{ readonly sha256: string; readonly bytes: number }> {
  const digest = runningDigest();
  let bytes = 0;
  await publish(path, (handle) => body.pipeTo(new WritableStream<Uint8Array>({
    async write(chunk) {
      await writeAll(handle, chunk);
      digest.update(chunk);
      bytes += chunk.byteLength;
    },
  }), signal ? { signal } : {}), signal);
  return { sha256: digest.hex(), bytes };
}

export async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try { await handle.sync(); } finally { await handle.close(); }
}

export async function removeDirectory(directory: string, names: readonly string[]): Promise<boolean> {
  try {
    await privatePath(directory);
    for (const name of names) {
      const path = join(directory, name);
      let status;
      try { status = await lstat(path); }
      catch (error) { if (missing(error)) continue; throw error; }
      if (!status.isFile() || status.isSymbolicLink()) return false;
      await unlink(path);
    }
    await rmdir(directory);
    try { await lstat(directory); return false; }
    catch (error) { return missing(error); }
  } catch { return false; }
}
