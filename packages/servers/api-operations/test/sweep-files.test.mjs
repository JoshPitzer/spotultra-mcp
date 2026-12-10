import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { liveOperations, sample, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

const encoded = liveOperations.flatMap((id) => valueSourceOf(id).members.filter((member) => member.encoded !== undefined).map((member) => ({ id, member })));
const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x41, 0x0a]);

function element(leaf, sibling, value, reference) {
  return { path: "part.bin", [sibling]: value, [leaf]: reference };
}

test("every input the corpus says a sibling encodes takes a file's bytes as base64 through the real executor when the sibling says so, and refuses them as text when it does not", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sweep-files-"));
  const files = join(root, "files");
  await mkdir(files);
  await writeFile(join(files, "part.bin"), bytes);
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const service = fakeService(calls);
  const api = await corpusRuntime(t, async (url, init) => service(url, { ...init, body: init.body == null ? init.body : await new Response(init.body).text() }), { files_root: files });
  assert.ok(encoded.length >= 90, `${encoded.length} inputs`);
  let sent = 0;
  const ungenerated = [];
  for (const { id, member } of encoded) {
    const form = await operationHandlers.operation_form(api, { id });
    const [list, leaf] = member.member.slice("body:".length).split("[].");
    const sibling = member.encoded.when.member.split("[].")[1];
    assert.ok(leaf !== undefined && sibling !== undefined, `${id}: ${member.member}`);
    const top = list.split(".")[0];
    const input = {};
    for (const slot of form.slots) if (slot.required && slot.server_owned !== true && slot.name !== top && !slot.name.startsWith(`${top}.`)) input[slot.key] = sample(slot.descriptor, slot.name);
    const slot = form.slots.find((candidate) => candidate.location === "body" && candidate.name === list);
    assert.notEqual(slot, undefined, `${id}: no slot for ${list}`);
    const before = calls.length;
    const marked = await operationHandlers.operation_call(api, { id, operation_sha256: form.operation_sha256, input, from_file: { [slot.key]: [element(leaf, sibling, member.encoded.when.values[0], { file: "part.bin" })] } }, signal);
    const elsewhere = (marked.violations ?? []).length > 0 && marked.violations.every((violation) => violation.key !== slot.key);
    if (marked.error !== undefined && elsewhere) { ungenerated.push(id); continue; }
    assert.equal(marked.error, undefined, `${id}: ${JSON.stringify(marked.message ?? marked.violations ?? marked.error)}`);
    const written = list.split(".").reduce((value, key) => value?.[key], JSON.parse(calls[before].body))[0][leaf];
    assert.equal(written, bytes.toString("base64"), id);
    const after = calls.length;
    const unmarked = await operationHandlers.operation_call(api, { id, operation_sha256: form.operation_sha256, input, from_file: { [slot.key]: [element(leaf, sibling, "SomethingElse", { file: "part.bin" })] } }, signal);
    assert.match(String(unmarked.message ?? unmarked.error?.message), /not valid UTF-8 text|allowed/u, id);
    assert.equal(calls.length, after, `${id}: the refused request was sent`);
    sent += 1;
  }
  assert.ok(sent >= encoded.length * 0.9, `${sent} of ${encoded.length} sent; a generated value did not fit another input of: ${ungenerated.join(", ")}`);
});
