import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readdir, readlink, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, relative, sep } from "node:path";
import type { LocalFile, OperationFileReader } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { storageConfig } from "./config.js";
import { refuse } from "./files.js";

const { errors, local } = storageConfig;
const resolution = errors.resolution;

type Target = Readonly<Record<string, { readonly code: string; readonly message: string }>>;

function refused(target: Target, reason: string, filesystemCode?: string): never {
  const cause = target[reason]!;
  throw new ApiOperationsError(cause.code, cause.message, { reason, ...(filesystemCode === undefined ? {} : { filesystem_code: filesystemCode }) });
}

function failed(target: Target, error: unknown): never {
  const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
  const cause = Object.entries(resolution.causes).find(([, codes]) => code !== undefined && codes.includes(code))?.[0];
  return refused(target, cause ?? resolution.fallback, code);
}

async function attempt<T>(target: Target, work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) { return failed(target, error); }
}

function steps(path: string): string[] {
  return path.split(sep).filter((step) => step.length > 0 && step !== local.current_step);
}

function after(head: readonly string[], path: readonly string[]): string[] | undefined {
  return path.length >= head.length && head.every((step, index) => path[index] === step) ? path.slice(head.length) : undefined;
}

function outside(): never {
  return refuse(errors.file_outside);
}

function changed(): never {
  return refuse({ code: shared.codes.file_changed, message: errors.file_changed });
}

interface Seen {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly ctime: bigint;
}

interface Placed {
  readonly location: string;
  readonly seen: readonly Seen[];
}

async function confirm(seen: readonly Seen[]): Promise<void> {
  for (const step of seen) {
    const now = await lstat(step.path, { bigint: true }).catch(() => undefined);
    if (now === undefined || now.isSymbolicLink() || now.dev !== step.dev || now.ino !== step.ino) outside();
    if (now.ctimeNs !== step.ctime) changed();
  }
}

async function left(seen: readonly Seen[]): Promise<never> {
  await confirm(seen);
  return outside();
}

async function guarded<T>(seen: readonly Seen[], target: Target, work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    await confirm(seen);
    return failed(target, error);
  }
}

function revision(facts: BigIntStats): string {
  return [facts.dev, facts.ino, facts.size, facts.mtimeNs, facts.ctimeNs].join(local.shown_separator);
}

export function createFileReader(root: string | undefined): OperationFileReader {
  const configured = root === undefined ? [] : [steps(root)];
  async function base(): Promise<string> {
    if (root === undefined) refused(resolution.root, resolution.unconfigured);
    return attempt(resolution.root, () => realpath(root));
  }
  async function remainder(folder: string, path: string): Promise<string[] | undefined> {
    const given = steps(path);
    const spelled = [steps(folder), ...configured].map((head) => after(head, given)).find((rest) => rest !== undefined);
    if (spelled !== undefined) return spelled;
    const own = await attempt(resolution.root, () => stat(folder, { bigint: true }));
    const top = parse(path).root;
    const rooted = steps(top).length;
    for (let length = rooted + 1; length < given.length; length += 1) {
      const facts = await stat(join(top, ...given.slice(rooted, length)), { bigint: true }).catch(() => undefined);
      if (facts !== undefined && facts.dev === own.dev && facts.ino === own.ino) return given.slice(length);
    }
    return undefined;
  }
  async function placed(folder: string, path: string, target: Target): Promise<Placed> {
    const pending = await remainder(folder, path) ?? outside();
    const seen: Seen[] = [];
    let at = folder;
    let hops = 0;
    while (pending.length > 0) {
      const step = pending.shift()!;
      if (step === local.parent_step) {
        if (at === folder) await left(seen);
        seen.pop();
        at = dirname(at);
        continue;
      }
      const next = join(at, step);
      const entry = await guarded(seen, target, () => lstat(next, { bigint: true }));
      if (!entry.isSymbolicLink()) {
        seen.push({ path: next, dev: entry.dev, ino: entry.ino, ctime: entry.ctimeNs });
        at = next;
        continue;
      }
      hops += 1;
      if (hops > local.max_link_hops) await left(seen);
      const link = await guarded(seen, target, () => readlink(next));
      if (!isAbsolute(link)) {
        pending.unshift(...steps(link));
        continue;
      }
      const inner = await remainder(folder, link) ?? await left(seen);
      seen.length = 0;
      at = folder;
      pending.unshift(...inner);
    }
    return { location: at, seen };
  }
  async function find(reference: string): Promise<LocalFile> {
    return findWithin(await base(), reference);
  }
  async function findWithin(folder: string, reference: string): Promise<LocalFile> {
    if (reference.length === 0 || reference.length > local.max_path_length) refused(resolution.file, resolution.absent);
    const { location: file, seen } = await placed(folder, isAbsolute(reference) ? reference : join(folder, reference), resolution.file);
    if (!file.startsWith(folder + sep)) outside();
    const facts = await guarded(seen, resolution.file, () => stat(file, { bigint: true }));
    await confirm(seen);
    if (!facts.isFile()) refuse(errors.file_not_a_file);
    return { path: relative(folder, file).split(sep).join(local.shown_separator), location: file, bytes: Number(facts.size), revision: revision(facts) };
  }
  async function* list(reference: string): AsyncGenerator<LocalFile | undefined> {
    const folder = await base();
    if (reference.length > local.max_path_length) refused(resolution.folder, resolution.absent);
    const { location: within, seen } = await placed(folder, isAbsolute(reference) ? reference : join(folder, reference), resolution.folder);
    if (within !== folder && !within.startsWith(folder + sep)) outside();
    const facts = await guarded(seen, resolution.folder, () => stat(within));
    await confirm(seen);
    if (!facts.isDirectory()) refused(resolution.folder, resolution.absent);
    const folders = [within];
    while (folders.length) {
      const next = folders.pop()!;
      const { location: directory, seen: walked } = await placed(folder, next, resolution.folder);
      if (directory !== next) outside();
      yield undefined;
      const entries = await guarded(walked, resolution.folder, () => readdir(directory, { withFileTypes: true }));
      await confirm(walked);
      for (const entry of entries) {
        if (entry.isFile()) yield await findWithin(folder, join(directory, entry.name));
        else {
          if (entry.isDirectory()) folders.push(join(directory, entry.name));
          yield undefined;
        }
      }
    }
  }
  return Object.freeze({
    find, list,
    async *chunks(location: string, signal?: AbortSignal, start?: number, expectedRevision?: string): AsyncGenerator<Uint8Array> {
      const found = await find(location);
      if (found.location !== location) outside();
      signal?.throwIfAborted();
      const handle = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = await handle.stat({ bigint: true });
        if (!opened.isFile()) refuse(errors.file_not_a_file);
        const checked = await find(location);
        if (checked.location !== location) outside();
        if (revision(opened) !== checked.revision || expectedRevision !== undefined && checked.revision !== expectedRevision) changed();
        yield* handle.createReadStream({ highWaterMark: local.chunk_bytes, ...(start === undefined ? {} : { start }), ...(signal === undefined ? {} : { signal }) });
      } finally { await handle.close(); }
    },
  });
}
