import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export async function writeCorpusFile(root, path, content) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
}

export const dimensionNames = ["action", "resource", "part", "parent", "scope", "selection", "access"];

export async function writeDimensionLabels(root, id, labels) {
  const [plane, number] = id.split("/");
  if (labels.length === 0) return;
  const dimensions = Object.fromEntries(dimensionNames.map((name) => {
    const seen = [];
    let holdsNull = false;
    for (const values of labels) {
      const value = values[name] ?? null;
      if (value === null) { holdsNull = true; continue; }
      for (const word of value.toLowerCase().split(/[^a-z0-9]+/u)) if (word !== "" && !seen.includes(word)) seen.push(word);
    }
    return [name, { words: seen.join(" "), null: holdsNull }];
  }));
  await writeCorpusFile(root, `${id}/index-dimensions.json`, { plane, id: number, dimensions, built_at: "2026-12-12T00:00:00+00:00" });
}
