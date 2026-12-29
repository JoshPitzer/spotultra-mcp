import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { operationHandlers } from "../../dist/src/server/operations.js";
import { rowsOf } from "./plan-groups.mjs";

const fresh = new AbortController().signal;
const limits = JSON.parse(await readFile(new URL("../../config/runs/limits.json", import.meta.url), "utf8"));
const codes = JSON.parse(await readFile(new URL("../../config/runs/codes.json", import.meta.url), "utf8"));
export const running = limits.running_status;

function asked(request) {
  return request.read !== undefined || request.status !== undefined || request.cancel !== undefined;
}

export function settledRunner(runner) {
  return Object.freeze({
    ...runner,
    async handle(request, context, signal) {
      const view = await runner.handle(request, context, signal);
      if (view.status !== running || asked(request)) return view;
      await runner.idle();
      return runner.handle({ run_id: view.run_id, status: true }, context, fresh);
    },
  });
}

export async function settledRun(runtime, request, signal) {
  const view = await operationHandlers.operation_run(runtime, request, signal);
  if (view.status !== running || asked(request)) return view;
  await runtime.runner.idle();
  return operationHandlers.operation_run(runtime, { run_id: view.run_id, status: true }, fresh);
}

export async function statusAfterRestart(runner, run_id, context) {
  const view = await runner.handle({ run_id, status: true }, context, fresh);
  if (view.status !== running) return view;
  await runner.idle();
  return runner.handle({ run_id, status: true }, context, fresh);
}

export async function restartFolder(t, prefix) {
  const restart = { root: await mkdtemp(join(tmpdir(), prefix)), runtime: undefined };
  t.after(async () => { await restart.runtime?.close(); await rm(restart.root, { recursive: true, force: true }); });
  return restart;
}

export async function confirmedRun(runner, request, context, signal) {
  let view = await runner.handle(request, context, signal);
  while (view.status === codes.statuses.needs_confirmation) view = await runner.handle({ run_id: view.run_id, confirm: view.confirmation.digest }, context, signal);
  return view;
}

export function targetRows(view) {
  return rowsOf(view.confirmation?.targets, "ref");
}

export function writeRows(view) {
  return rowsOf(view.confirmation?.writes);
}

export function defaultedRows(view) {
  return rowsOf(view.confirmation?.defaulted, "ref");
}

export function itemRows(view) {
  return rowsOf(view.items, "id");
}

export function candidateRows(view, ref) {
  const held = ref === undefined ? Object.values(view.candidates ?? {})[0] : view.candidates?.[ref];
  return rowsOf(held, "token");
}

export function runQuestions(view) {
  return rowsOf(view.questions, "ref").map((row) => ({ ...row, key: row.form, form: view.forms?.[row.form] }));
}

export function readAs(holder) {
  return Object.values(holder?.conditions_read_as ?? {}).flat();
}
