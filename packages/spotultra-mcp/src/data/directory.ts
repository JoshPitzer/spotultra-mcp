import { stat } from "node:fs/promises";

export async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then((status) => status.isDirectory(), () => false);
}
