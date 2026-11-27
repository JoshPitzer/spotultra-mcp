import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { configurationConfig } from "../configuration/config.js";
import type { RuntimeSettings } from "../configuration/types.js";
import { alive } from "./endpoints.js";

const files = configurationConfig.files;

export interface SpoolWriter {
  readonly path: string;
  write(bytes: Uint8Array): Promise<void>;
  end(): Promise<void>;
  discard(): Promise<void>;
}

export interface Spool {
  readonly folder: string;
  open(): Promise<SpoolWriter | undefined>;
  remove(paths: readonly string[]): Promise<void>;
  close(): Promise<void>;
}

function spooledIn(folder: string, value: unknown): value is string {
  return typeof value === "string" && dirname(value) === folder;
}

export async function expandSpooled(value: unknown, folder: string): Promise<unknown> {
  if (spooledIn(folder, value)) return new TextDecoder(files.decoder_label).decode(await readFile(value));
  if (Array.isArray(value)) {
    const entries: unknown[] = [];
    for (const entry of value) entries.push(await expandSpooled(entry, folder));
    return entries;
  }
  if (value === null || typeof value !== "object") return value;
  const output: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(value)) output[name] = await expandSpooled(entry, folder);
  return output;
}

export async function sweepSpool(folder: string, settings: RuntimeSettings["direct_host"]): Promise<void> {
  const parent = dirname(folder);
  let names: string[];
  try { names = await readdir(parent); }
  catch { return; }
  for (const name of names) {
    const pid = Number(name);
    if (Number.isSafeInteger(pid) && String(pid) === name && pid !== process.pid && !alive(pid, settings)) await rm(join(parent, name), { recursive: true, force: true });
  }
}

export function createSpool(folder: string): Spool {
  const dataRoot = dirname(dirname(folder));
  return {
    folder,
    async open() {
      const ready = await stat(dataRoot).then((facts) => facts.isDirectory(), () => false);
      if (!ready) return undefined;
      await mkdir(folder, { recursive: true, mode: files.private_directory_mode });
      const path = join(folder, randomUUID());
      const handle = await open(path, files.write_flag, files.private_file_mode);
      let closed = false;
      const finish = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        await handle.close();
      };
      return {
        path,
        async write(bytes) { await handle.appendFile(bytes); },
        end: finish,
        async discard() {
          await finish().catch(() => undefined);
          await rm(path, { force: true });
        },
      };
    },
    async remove(paths) {
      await Promise.allSettled(paths.map((path) => rm(path, { force: true })));
    },
    async close() {
      await rm(folder, { recursive: true, force: true });
    },
  };
}
