import { shared } from "../../shared/config.js";

const TYPES = shared.contract.member_types;

export function scalarMatches(type: string, value: unknown): boolean {
  return type === TYPES.string ? typeof value === "string"
    : type === TYPES.integer ? typeof value === "number" && Number.isSafeInteger(value)
    : type === TYPES.number ? typeof value === "number" && Number.isFinite(value)
    : type === TYPES.boolean && typeof value === "boolean";
}
