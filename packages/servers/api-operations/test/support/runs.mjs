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

export async function confirmedRun(runner, request, context, signal) {
  let view = await runner.handle(request, context, signal);
  while (view.status === codes.statuses.needs_confirmation) view = await runner.handle({ run_id: view.run_id, confirm: view.confirmation.digest }, context, signal);
  return view;
}
