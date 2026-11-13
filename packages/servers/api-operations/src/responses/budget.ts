import type { ProjectionContext } from "./types.js";
import { utf8Bytes } from "../contracts/index.js";
import { BudgetExhausted, FALSE_JSON_BYTES, TRUE_JSON_BYTES } from "./primitives.js";

export function consumeWorkUnit(ctx: ProjectionContext): void {
  if (ctx.budget.workUnits <= 0) {
    throw new BudgetExhausted();
  }
  ctx.budget.workUnits -= 1;
}

export function addScalarBytes(ctx: ProjectionContext, bytes: number): void {
  const next = ctx.budget.scalarBytes + bytes;
  if (!Number.isSafeInteger(next) || next > ctx.maxBytes) {
    throw new BudgetExhausted();
  }
  ctx.budget.scalarBytes = next;
}

export function accountScalar(ctx: ProjectionContext, value: string | number | boolean): void {
  if (typeof value === "string") {
    if (value.length > ctx.maxBytes) {
      throw new BudgetExhausted();
    }
    addScalarBytes(ctx, utf8Bytes(value));
    return;
  }
  if (typeof value === "boolean") {
    addScalarBytes(ctx, value ? TRUE_JSON_BYTES : FALSE_JSON_BYTES);
    return;
  }
  addScalarBytes(ctx, JSON.stringify(value).length);
}
