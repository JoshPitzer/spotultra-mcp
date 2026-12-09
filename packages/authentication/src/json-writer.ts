import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

interface JsonTarget {
  readonly directory: string;
  readonly path: string;
}

interface JsonFileSettings {
  readonly directory_mode: number;
  readonly file_mode: number;
  readonly write_flag: string;
  readonly encoding: string;
  readonly temporary_suffix: string;
}

export async function writeJson(target: JsonTarget, record: () => unknown, files: JsonFileSettings, failure: () => Error): Promise<void> {
  await mkdir(target.directory, { recursive: true, mode: files.directory_mode });
  const temporary = join(target.directory, `${randomUUID()}${files.temporary_suffix}`);
  try {
    const file = await open(temporary, files.write_flag, files.file_mode);
    try {
      await file.writeFile(JSON.stringify(record()), files.encoding as BufferEncoding);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, target.path);
  } catch {
    await unlink(temporary).catch(() => undefined);
    throw failure();
  }
}
