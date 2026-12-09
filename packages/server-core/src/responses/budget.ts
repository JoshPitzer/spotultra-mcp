import type { ProjectionContext, ProjectionLimits } from "./types.js";
import { utf8Bytes } from "../contracts/index.js";
import { BudgetExhausted } from "./errors.js";
import { responsesConfig } from "./config.js";

const { projection } = responsesConfig;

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

export const TRUE_JSON_BYTES = projection.literal_bytes.true;

export const FALSE_JSON_BYTES = projection.literal_bytes.false;

export const NULL_JSON_BYTES = projection.literal_bytes.null;

export function validProjectionLimits(value: ProjectionLimits | undefined): value is ProjectionLimits {
  return value !== undefined && [
    value.defaultMaxItems, value.defaultMaxBytes, value.minMaxItems, value.maxMaxItems,
    value.minMaxBytes, value.maxMaxBytes, value.maxSelectPaths, value.maxPathBytes,
    value.workUnits, value.storedMaxItems, value.storedMaxBytes, value.storedWorkUnits,
    value.maxCollectionScanContainers,
  ].every((bound) => Number.isSafeInteger(bound) && bound > 0)
    && value.minMaxItems <= value.defaultMaxItems && value.defaultMaxItems <= value.maxMaxItems
    && value.minMaxBytes <= value.defaultMaxBytes && value.defaultMaxBytes <= value.maxMaxBytes
    && value.storedMaxItems >= value.maxMaxItems && value.storedMaxBytes >= value.maxMaxBytes;
}
