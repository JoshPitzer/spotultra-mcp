import { shared } from "./config.js";

export function sameNameKey(name: string): string {
  return name.normalize(shared.text.name_normalization).trim().toLowerCase();
}
