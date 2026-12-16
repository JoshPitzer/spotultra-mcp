import assert from "node:assert/strict";
import test from "node:test";
import { loadOperationCorpus } from "@spotultra/server-core";
import { loadDiagnosticPolicy } from "../dist/src/operations/diagnostic-policy.js";
import { errorCode } from "../dist/src/tools/codes.js";
import { corpusRoot } from "./support/corpus.mjs";

test("Analysis Services detail codes have precedence over operation-specific error paths", async () => {
  const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
  const policy = await loadDiagnosticPolicy(corpus);
  const paths = [["error", "code"]];
  const envelope = { error: { code: "Outer", nested: { details: [
    { code: "Other", detail: { value: "Ignored" } },
    { code: "AnalysisServicesErrorCode", detail: { value: "123" } },
  ] } } };
  assert.equal(errorCode(JSON.stringify(envelope), paths, policy), "123");
  assert.equal(errorCode(envelope, [], policy), "123");
  await assert.rejects(loadDiagnosticPolicy({}), { code: "service_errors_invalid" });
  assert.equal(errorCode({ error: { code: "Outer" } }, paths, policy), "Outer");
  assert.equal(errorCode("not JSON", paths, policy), null);
});
