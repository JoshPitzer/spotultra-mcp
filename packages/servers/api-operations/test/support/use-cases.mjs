import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { corpusRoot } from "./corpus.mjs";
import { liveOperations } from "./generate.mjs";

export function useCases() {
  const found = [];
  for (const id of liveOperations) {
    const [plane, number] = id.split("/");
    const file = join(corpusRoot, plane, number, "use-cases.md");
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const title = /^## \d+\. (.+)$/u.exec(line)?.[1];
      if (title !== undefined) found.push({ id, query: title.trim() });
    }
  }
  return found;
}
