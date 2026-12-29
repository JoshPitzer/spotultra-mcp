import { readFile } from "node:fs/promises";
import { operationHandlers } from "../../dist/src/server/operations.js";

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

export async function confirmedRun(runner, request, context, signal) {
  let view = await runner.handle(request, context, signal);
  while (view.status === codes.statuses.needs_confirmation) view = await runner.handle({ run_id: view.run_id, confirm: view.confirmation.digest }, context, signal);
  return view;
}

export function tableRows(table, key = table?.columns?.[0]) {
  if (table === undefined || table === null) return [];
  const { columns, rows, ...rare } = table;
  return rows.map((row) => {
    const entry = Object.fromEntries(columns.map((column, index) => [column, row[index]]));
    const extra = Object.fromEntries(Object.entries(rare).filter(([, values]) => values !== null && typeof values === "object" && !Array.isArray(values) && Object.hasOwn(values, String(entry[key]))).map(([field, values]) => [field, values[String(entry[key])]]));
    return { ...entry, ...extra };
  });
}

export function targetRows(view) {
  return tableRows(view.confirmation?.targets, "ref");
}

export function writeRows(view) {
  return tableRows(view.confirmation?.writes);
}

export function defaultedRows(view) {
  return tableRows(view.confirmation?.defaulted, "ref");
}

export function itemRows(view) {
  return tableRows(view.items, "id");
}

export function candidateRows(view, ref) {
  const held = ref === undefined ? Object.values(view.candidates ?? {})[0] : view.candidates?.[ref];
  return tableRows(held, "token");
}

export function runQuestions(view) {
  return tableRows(view.questions, "ref").map((row) => ({ ...row, key: row.form, form: view.forms?.[row.form] }));
}

export function readAs(holder) {
  return Object.values(holder?.conditions_read_as ?? {}).flat();
}
