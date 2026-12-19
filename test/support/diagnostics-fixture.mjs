import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const corpus = process.env.SPOTULTRA_TEST_CORPUS_ROOT ?? fileURLToPath(new URL("../../../spotultra-corpus/", import.meta.url));
const profile = "servers/microsoft/service-errors.json";

export async function copyServiceDiagnostics(root) {
  const target = join(root, profile);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(corpus, profile), target);
}
