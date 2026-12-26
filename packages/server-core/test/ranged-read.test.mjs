import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { corpusExecutor } from "./support/corpus-executor.mjs";
import { loadOperationCorpus } from "../dist/src/index.js";

const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));
const corpusRoot = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, new URL("./support/settings.json", import.meta.url)));
const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const workspace = "00000000-0000-4000-8000-000000000010";
const item = "00000000-0000-4000-8000-000000000020";
const id = "onelake/43";

test("a ranged OneLake read uses its declared 206 variant and saves the download under its logical file name", async (t) => {
  if (!existsSync(join(corpusRoot, "index.json"))) throw new Error(settings.missing.replace("{path}", corpusRoot).replace("{variable}", settings.corpus_environment_variable));
  const contract = JSON.parse(readFileSync(join(corpusRoot, id, "operation-contract", "operation-contract.json"), "utf8"));
  const logical = contract.response.variants.find((variant) => variant.status === 206).private_artifact_output.logical_filename;
  const downloads = await mkdtemp(join(tmpdir(), "ranged-read-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
  const requests = [];
  const bytes = Buffer.from("first bytes");
  const executor = corpusExecutor(t, {
    corpus,
    downloads_root: downloads,
    credentials: { acquire: async () => "token" },
    fetch: async (url, init) => {
      requests.push({ url: String(url), headers: init.headers });
      return new Response(bytes, { status: 206, headers: { "content-type": "application/octet-stream", "content-range": `bytes 0-${bytes.length - 1}/100` } });
    },
  });
  t.after(() => executor.close());
  const entry = corpus.catalog.entry(id);
  const reply = await executor.send({ plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256, values: { "path:workspaceGUID": workspace, "path:itemGUID": item, "path:itemRelativePath": "Files/data.csv", "header:Range": `bytes=0-${bytes.length - 1}` } }, context);
  assert.equal(reply.outcome, "succeeded", reply.text);
  const result = JSON.parse(reply.text);
  assert.equal(result.http_status, 206);
  assert.equal(result.response_contract_status, 206);
  assert.equal(result.download.filename, logical);
  assert.deepEqual(await readFile(result.download.path), bytes);
  assert.equal(requests.length, 1);
});
