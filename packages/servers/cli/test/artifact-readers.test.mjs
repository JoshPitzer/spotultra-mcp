import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPayloadReader } from "../dist/src/layout/payload-files.js";
import { createDownloadedArtifactReader } from "../dist/src/operations/artifact-files.js";
import { body, list } from "../dist/src/operations/call.js";
import { operationsConfig } from "../dist/src/operations/config.js";
import { operationFor } from "../dist/src/operations/table.js";
import { operations } from "./support/bindings.mjs";
import { settleWrite } from "../dist/src/tools/files.js";
import { check, endsOf } from "../dist/src/work/step-lifecycle.js";

async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), "cli-artifacts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("payload reader buffers bytes without decoding and retains manifest and missing-file failures", async (t) => {
  const root = await folder(t);
  const reader = createPayloadReader();
  assert.deepEqual(await reader.parts(root), []);
  await writeFile(join(root, "parts.json"), "broken JSON");
  assert.deepEqual(await reader.parts(root), []);
  const parts = [{ path: "definition/é.bin", file: "0001.bin" }];
  await writeFile(join(root, "parts.json"), JSON.stringify({ parts }));
  assert.deepEqual(await reader.parts(root), parts);
  await assert.rejects(reader.bytes(root, parts[0].file), { code: "ENOENT" });
  const bytes = Buffer.from([0, 255, 128, 13, 10]);
  await writeFile(join(root, parts[0].file), bytes);
  assert.deepEqual(await reader.bytes(root, parts[0].file), bytes);
  await writeFile(join(root, "parts.json"), JSON.stringify({ parts: [...parts, ...parts] }));
  assert.deepEqual(await reader.parts(root), []);
});

test("download reader preserves inline identity, JSON values, page order, duplicates and read/parse errors", async (t) => {
  const root = await folder(t);
  const reader = createDownloadedArtifactReader();
  const inline = { value: [{ id: "inline" }] };
  assert.equal(await reader.body({ response: { data: inline } }), inline);
  assert.equal(await reader.body({ download: { path: 1 }, response: { data: inline } }), inline);
  assert.equal(await reader.bytes({ response: { data: inline } }), undefined);
  await writeFile(join(root, "one.json"), JSON.stringify({ value: ["é", 1] }));
  await writeFile(join(root, "two.json"), JSON.stringify({ value: [2] }));
  await writeFile(join(root, "other.json"), JSON.stringify({ value: "ignored" }));
  const document = { download: { path: root, [operationsConfig.executor.download_files]: ["two.json", null, "other.json", "one.json", "two.json"] } };
  assert.deepEqual(await reader.body(document, "value"), { value: [2, "é", 1, 2] });
  assert.deepEqual(await reader.body({ download: { path: root, [operationsConfig.executor.download_files]: [] } }, "value"), { value: [] });
  await assert.rejects(reader.body(document));
  await writeFile(join(root, "rows.json"), JSON.stringify({ value: ["unused"], records: ["selected"] }));
  const custom = { download: { path: root, [operationsConfig.executor.download_files]: ["rows.json"] } };
  assert.deepEqual(await reader.body(custom, "records"), { records: ["selected"] });
  const single = { download: { path: join(root, "one.json") }, response: { data: inline } };
  assert.deepEqual(await reader.body(single), { value: ["é", 1] });
  assert.deepEqual(await reader.bytes(single), Buffer.from(JSON.stringify({ value: ["é", 1] })));
  await writeFile(join(root, "bad.json"), "invalid");
  await assert.rejects(reader.body({ download: { path: join(root, "bad.json") } }), SyntaxError);
  for (const method of ["body", "bytes"]) await assert.rejects(reader[method]({ download: { path: join(root, "missing") } }), { code: "ENOENT" });
  await assert.rejects(reader.body({ download: { path: root, [operationsConfig.executor.download_files]: ["missing"] } }, "value"), { code: "ENOENT" });
});

test("operation body consumers use structural readers with opaque artifact references", async () => {
  const document = { artifact: "opaque" };
  const value = { value: [1, 2] };
  const call = { artifacts: { async body(given) {
    assert.equal(given, document);
    return value;
  } } };
  assert.equal(await body(call, { document }), value);
  assert.equal(await list(call, { document, collection: "value" }), value.value);
  const error = new Error("reader failure");
  await assert.rejects(body({ artifacts: { async body() { throw error; } } }, { document }), (caught) => caught === error);
});

test("file settlement owns Buffer equality and uncertainty while readers own artifact access", async (t) => {
  for (const mode of ["equal", "different", "absent", "download-error", "payload-error"]) await t.test(mode, async () => {
    const events = [];
    const document = { opaque: "download-reference" };
    const expected = Buffer.from([0, 255, 128]);
    const operation = operationFor(operations.read_file, false);
    const step = {
      subject: { kind: "project", identity: ["semantic-models", "00000000-0000-4000-8000-000000000001"] },
      args: { workspace: "00000000-0000-4000-8000-000000000002", item: "00000000-0000-4000-8000-000000000003", path: "data.bin", payload: "upload" },
      environment: {
        catalog: "/no-filesystem-needed",
        policies: { responses: { collection: () => undefined } },
        operations,
        identities: new Map([[operation.id, {}]]),
        redact: (value) => value,
        payloads: {
          async parts() { events.push("parts"); return [{ path: "data.bin", file: "0001.bin" }]; },
          async bytes() { events.push("payload"); if (mode === "payload-error") throw new Error(mode); return expected; },
        },
        artifacts: { async bytes(given) {
          events.push("download");
          assert.deepEqual(given, document);
          if (mode === "download-error") throw new Error(mode);
          return mode === "absent" ? undefined : mode === "different" ? Buffer.from([0, 255, 129]) : Buffer.from(expected);
        } },
        sessions: { async withSession(filesRoot, work) {
          assert.equal(filesRoot, undefined);
          events.push("session");
          try { return await work({ executor: { async send() { events.push("send"); return { outcome: operationsConfig.executor.succeeded, text: JSON.stringify(document) }; } } }); }
          finally { events.push("cleanup"); }
        } },
      },
    };
    const ends = endsOf("interrupted", true);
    const result = await check(step, settleWrite, ends);
    assert.equal(result.status, mode === "equal" ? "completed" : mode === "different" ? "failed" : "uncertain");
    if (mode === "different") assert.equal(result.error, ends.not_made);
    if (result.status === "uncertain") assert.equal(result.error, ends.unknown);
    assert.deepEqual(events, ["parts", "session", "send", "download", ...(["absent", "download-error"].includes(mode) ? [] : ["payload"]), "cleanup"]);
  });
});
