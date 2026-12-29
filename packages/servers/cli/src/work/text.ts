import { errors, refuse } from "../shared/errors.js";

export function textOf(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) refuse(errors.input_invalid, name);
  return value;
}
