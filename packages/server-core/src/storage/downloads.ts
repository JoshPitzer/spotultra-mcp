import { constants, createReadStream } from "node:fs";
import { mkdir, open, readFile, rename, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import type { DownloadedFile, DownloadRequest, OperationDownloadWriter } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { randomHex, runningDigest } from "../shared/digest.js";
import { ApiOperationsError } from "../shared/errors.js";
import { pattern } from "../shared/pattern.js";
import { storageConfig } from "./config.js";
import { fittedName, safeFilename } from "./filename.js";
import { exists, refuse } from "./files.js";

const { downloads, errors } = storageConfig;
const segmentName = pattern(shared.patterns.safe_filename);
const exclusive = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;

function fail(): never {
  refuse(errors.download_failed);
}

function segment(value: string): string {
  if (!segmentName.test(value) || value === shared.paths.current_segment || value === shared.paths.parent_segment) fail();
  return value;
}

async function folder(path: string): Promise<void> {
  try { await mkdir(path); }
  catch (error) { if (!exists(error)) throw error; }
}

async function writeAll(handle: FileHandle, bytes: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const written = await handle.write(bytes, offset, bytes.byteLength - offset, null);
    if (written.bytesWritten === 0) fail();
    offset += written.bytesWritten;
  }
}

async function stream(path: string, request: DownloadRequest, signal?: AbortSignal): Promise<{ readonly sha256: string; readonly bytes: number }> {
  const handle = await open(path, exclusive, request.owner_only ? constants.S_IRUSR | constants.S_IWUSR : undefined);
  const digest = runningDigest();
  let bytes = 0;
  try {
    await request.body.pipeTo(new WritableStream<Uint8Array>({
      async write(chunk) {
        await writeAll(handle, chunk);
        digest.update(chunk);
        bytes += chunk.byteLength;
      },
    }), signal ? { signal } : {});
  } finally { await handle.close(); }
  return { sha256: digest.hex(), bytes };
}

function candidate(name: string, attempt: number): string {
  return attempt === 0 ? name : fittedName(name, downloads.collision_separator + randomHex(downloads.collision_suffix_bytes));
}

async function publish(directory: string, temporary: string, name: string): Promise<string> {
  for (let attempt = 0; attempt < downloads.name_attempts; attempt += 1) {
    const filename = candidate(name, attempt);
    const target = join(directory, filename);
    let reserved: FileHandle;
    try { reserved = await open(target, exclusive); }
    catch (error) { if (exists(error)) continue; throw error; }
    await reserved.close();
    try { await rename(temporary, target); }
    catch (error) { await unlink(target).catch(() => undefined); throw error; }
    return filename;
  }
  return fail();
}

export function createDownloadWriter(root: string): OperationDownloadWriter {
  async function write(request: DownloadRequest, signal?: AbortSignal): Promise<DownloadedFile> {
    const plane = join(root, segment(request.plane));
    const operation = join(plane, segment(request.number));
    const directory = request.folder === undefined ? operation : join(operation, segment(request.folder));
    const temporary = join(directory, downloads.temporary_prefix + randomHex(downloads.temporary_bytes) + downloads.temporary_suffix);
    try {
      for (const path of [root, plane, operation, directory]) await folder(path);
      const content = await stream(temporary, request, signal);
      const stored = safeFilename(request.filenames);
      const filename = await publish(directory, temporary, stored.name);
      return Object.freeze({ path: join(directory, filename), filename, ...(stored.source === undefined || stored.source === filename ? {} : { original_filename: stored.source }), media_type: request.media_type, sha256: content.sha256, bytes: content.bytes });
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      if (error instanceof ApiOperationsError) throw error;
      return fail();
    }
  }
  return Object.freeze({
    write,
    read: (file: DownloadedFile) => readFile(file.path),
    chunks: (file: DownloadedFile, signal?: AbortSignal) => createReadStream(file.path, { signal }),
  });
}
