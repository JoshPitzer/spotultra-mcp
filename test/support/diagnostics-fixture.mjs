import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { corpusRoot } from "./corpus.mjs";

const profile = "servers/microsoft/service-errors.json";

export async function copyServiceDiagnostics(root) {
  const target = join(root, profile);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(corpusRoot, profile), target);
}
