import type { RunItemView, RunProgressState, RunView, StageProgress } from "./state.js";
import { RunStop } from "./run-errors.js";
import { ApiOperationsError, catalogConfig, shared, type FileSet, type OperationInvoker } from "@spotultra/server-core";
import type { PlanStep } from "../planning/execution-contract.js";
import { runsConfig } from "./config.js";
import type { FileRun, RunItem, Selection } from "./types.js";

const { codes, limits, texts } = runsConfig;
const stops = codes.stop_reasons;
const phases = codes.phases;
const effects = catalogConfig.effects;

function fileStage(progress: Pick<RunProgressState, "file">, invoker: OperationInvoker, named: FileSet): StageProgress<FileRun> {
  return progress.file(() => ({
    phase: phases.inventory, inventory: { scan: invoker.files(named), found: new Map() },
    cursor: 0, batchEnd: 0, onceDone: false, nextWriteAt: 0, digest: "", totalBytes: 0,
    reviewed: [], approved: new Map(), fileSample: [], fileSampleBytes: 0,
  }));
}

async function collectFiles(inventory: NonNullable<FileRun["inventory"]>, named: FileSet, goals: readonly PlanStep[], checkBudget: () => void): Promise<{ selection: Selection; items: RunItem[]; totalBytes: number }> {
  for (;;) {
    checkBudget();
    const next = await inventory.scan.next().catch((error: unknown) => {
      throw new RunStop(stops.files_unavailable, error instanceof ApiOperationsError ? error.message : texts.files_unavailable);
    });
    if (next.done) break;
    if (next.value !== undefined && !inventory.found.has(next.value.path)) inventory.found.set(next.value.path, next.value);
  }
  const paths = [...inventory.found.keys()];
  if ("folder" in named) paths.sort();
  if (paths.length === 0 && goals.some((goal) => goal.effect === effects.write)) throw new RunStop(stops.empty_set, texts.no_files);
  const separator = shared.paths.separator;
  const records = paths.map((found) => {
    const { destination: path, bytes } = inventory.found.get(found)!;
    const at = path.lastIndexOf(separator);
    return { path, name: path.slice(at + separator.length), folder: at < 0 ? "" : path.slice(0, at), bytes };
  });
  const read = { records, complete: true, first_page_only: false, pages: 0 };
  const items = records.map((record, index) => ({ index, name: paths[index]!, record, identity: paths[index]!, localFile: inventory.found.get(paths[index]!)!, steps: new Map() }));
  return { selection: { records, identities: paths, names: paths, read }, items, totalBytes: records.reduce((total, record) => total + record.bytes, 0) };
}

export async function inventoryFileSelection(invoker: OperationInvoker, named: FileSet, goals: readonly PlanStep[], checkBudget: () => void) {
  const scan = invoker.files(named);
  try { return await collectFiles({ scan, found: new Map() }, named, goals, checkBudget); }
  finally { await scan.return(undefined); }
}

async function inventoryFiles(run: Pick<RunView, "plan">, progress: Pick<RunProgressState, "setItems">, remember: (ref: string, selection: Selection) => void, files: StageProgress<FileRun>, named: FileSet, goals: readonly PlanStep[], checkBudget: () => void): Promise<void> {
  const { selection, items, totalBytes } = await collectFiles(files.inventory!, named, goals, checkBudget);
  delete files.inventory;
  remember(run.plan.set!.ref, selection);
  progress.setItems(items);
  files.totalBytes = totalBytes;
  files.phase = phases.review;
}

export async function inventoriedFiles(run: Pick<RunView, "plan">, progress: Pick<RunProgressState, "file" | "setItems">, invoker: OperationInvoker, remember: (ref: string, selection: Selection) => void, named: FileSet, goals: readonly PlanStep[], checkBudget: () => void): Promise<StageProgress<FileRun>> {
  const files = fileStage(progress, invoker, named);
  if (files.phase === phases.inventory) await inventoryFiles(run, progress, remember, files, named, goals, checkBudget);
  return files;
}

export function batchEnd(items: readonly RunItemView[], start: number, stepsPerItem: number): number {
  const { work_bytes, file_overhead_bytes } = limits.file_batch;
  const steps = Math.max(1, stepsPerItem);
  let work = 0;
  let end = start;
  while (end < items.length) {
    const item = items[end]!;
    const bytes = (item.localFile!.bytes + Buffer.byteLength(item.name) + file_overhead_bytes) * steps;
    if (end > start && work + bytes > work_bytes) break;
    work += bytes;
    end += 1;
  }
  return end;
}
