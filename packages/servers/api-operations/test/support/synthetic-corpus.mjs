import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export async function writeCorpusFile(root, path, content) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
}
