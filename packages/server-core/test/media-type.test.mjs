import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { store } from "../dist/src/execution/executor/response-storage/index.js";
import { isXmlMediaType } from "../dist/src/execution/media-type.js";
import { createDownloadWriter } from "../dist/src/storage/downloads.js";

const sheet = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const packaged = Buffer.from([0x50, 0x4b, 3, 4, 0xff, 0xfe]);

test("a media type is XML by its own name or its +xml suffix", () => {
  for (const type of ["application/xml", "text/xml", "application/atom+xml", "image/svg+xml", `${sheet}.main+xml`]) assert.equal(isXmlMediaType(type), true, type);
  for (const type of [sheet, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/xml-dtd", "application/json", "text/plain", ""]) assert.equal(isXmlMediaType(type), false, type);
});

async function setAside(t, body, mediaType) {
  const root = await mkdtemp(join(tmpdir(), "media-type-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const writer = createDownloadWriter(root);
  const reads = [];
  const downloads = { ...writer, read: (file) => { reads.push(file.filename); return writer.read(file); } };
  const contract = { responseVariants: [{ status: 200, lifecycle: { kind: "terminal" }, root: null }] };
  const plan = { operation: { contract, enums: new Map(), entry: { provider: "fabric", reference_id: "7" } } };
  const response = { status: 200, headers: {}, body: new Blob([body]).stream(), media_type: mediaType };
  const stored = await store({ input: { downloads, limits: {} } }, plan, { response, response_contract_status: 200 });
  assert.deepEqual(await readFile(stored.set_aside.path), Buffer.from(body));
  return { filename: stored.set_aside.filename, body: stored.body, reads };
}

test("an undeclared Office body is saved without being read back, and an XML body is read as text", async (t) => {
  assert.deepEqual(await setAside(t, packaged, sheet), { filename: "response.xlsx", body: undefined, reads: [] });
  assert.deepEqual(await setAside(t, "<a/>", "application/atom+xml"), { filename: "response.xml", body: "<a/>", reads: ["response.xml"] });
});
