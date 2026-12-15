import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { catalogConfig } from "@spotultra/server-core";

export async function writeCorpusFile(root, path, content) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
}

const { names: dimensionNames, index_file: indexFile, index_keys: keys } = catalogConfig.search.dimensions;

export async function writeDimensionLabels(root, id, labels) {
  const [plane, number] = id.split("/");
  if (labels.length === 0) return;
  const dimensions = Object.fromEntries(dimensionNames.map((name) => {
    const phrases = [];
    let holdsNull = false;
    for (const values of labels) {
      const value = values[name] ?? null;
      if (value === null) { holdsNull = true; continue; }
      const phrase = value.toLowerCase().split(/\s+/u).filter(Boolean).join(" ");
      if (phrase !== "" && !phrases.includes(phrase)) phrases.push(phrase);
    }
    return [name, { [keys.values]: phrases, [keys.null]: holdsNull }];
  }));
  await writeCorpusFile(root, `${id}/${indexFile}`, { plane, id: number, [keys.dimensions]: dimensions, built_at: "2026-12-12T00:00:00+00:00" });
}

export async function writePermissions(root, contracts, scopes) {
  const operations = Object.fromEntries(Object.keys(contracts).map(id => [id, scopes[id]
    ? { kind: "required", all_of: [{ any_of: scopes[id] }] }
    : { kind: contracts[id].execution_identity === "application_only" ? "application_only" : "unspecified" }]));
  await writeCorpusFile(root, "operation-permissions.json", { document: "operation-permissions", operations });
}
