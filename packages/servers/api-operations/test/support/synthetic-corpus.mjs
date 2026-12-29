import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { catalogConfig, sourcesConfig } from "@spotultra/server-core";
import { copyServiceDiagnostics } from "../../../../../test/support/diagnostics-fixture.mjs";
import { rulesDocument } from "../fixtures/rules.mjs";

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

export async function writeExecutionIdentity(root, id, contract, delegated_scopes) {
  const { plane, spotultra_id, operation, execution_identity } = contract;
  await writeCorpusFile(root, `${id}/execution-identity.json`, {
    document: "operation-execution-identity", plane, spotultra_id, operation, execution_identity, delegated_scopes,
  });
}

async function writeContract(root, id, contract) {
  await writeCorpusFile(root, `${id}/operation-contract/operation-contract.json`, contract);
}

export async function writeFixtureOperation(root, id, contract) {
  await writeContract(root, id, contract);
  await writeExecutionIdentity(root, id, contract, { kind: "unspecified" });
}

async function writePermissions(root, contracts, scopes) {
  for (const [id, contract] of Object.entries(contracts)) {
    const declaration = scopes[id]
      ? { kind: "required", all_of: [{ any_of: scopes[id] }] }
      : { kind: contract.execution_identity === "application_only" ? "application_only" : "unspecified" };
    await writeExecutionIdentity(root, id, contract, declaration);
  }
}

export async function writeValueSource(root, id, { plane, spotultra_id }, source) {
  await writeCorpusFile(root, `${id}/operation-contract/operation-contract-value-source.json`, { document: sourcesConfig.shape.documents.operation, plane, spotultra_id, rules: "value-source-rules.json", ...source });
  await writeCorpusFile(root, `${id}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane, spotultra_id, members: [] });
}

export async function writeDescription(root, id, { operation, path }, capability) {
  await writeCorpusFile(root, `${id}/what-it-does.md`, `---\ncapability: ${capability}\npath: ${path}\n---\n\n## What it does\n\n${operation}.\n`);
  await writeCorpusFile(root, `${id}/search-terms.md`, `## Search terms\n\n1. ${operation}\n`);
}

export async function writeSyntheticCorpus(t, { name, capability, contracts, valueSources, scopes = {} }) {
  const root = await mkdtemp(join(tmpdir(), `${name}-corpus-`));
  const downloads = await mkdtemp(join(tmpdir(), `${name}-downloads-`));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  const ids = {};
  for (const [key, contract] of Object.entries(contracts)) {
    const [plane, id] = key.split("/");
    (ids[plane] ??= {})[id] = { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" };
    await writeContract(root, key, contract);
    await writeValueSource(root, key, contract, valueSources[key]);
    await writeDescription(root, key, contract, `${capability}/${contract.operation.toLowerCase()}`);
  }
  await writePermissions(root, contracts, scopes);
  await writeCorpusFile(root, "index.json", { ids });
  await copyServiceDiagnostics(root);
  await writeCorpusFile(root, sourcesConfig.layout.rules_file, rulesDocument());
  return { root, downloads };
}
