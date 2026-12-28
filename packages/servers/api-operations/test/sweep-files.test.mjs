import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { executionConfig } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, corpusSweep, signal } from "./support/corpus.mjs";
import { liveOperations, sample, sampleFor, setDotted, valueSourceOf } from "./support/generate.mjs";
import { valueAt as at } from "./support/list-elements.mjs";
import { fakeService } from "./support/service.mjs";
import { expandedForm } from "./support/form-replies.mjs";

const encoded = liveOperations.flatMap((id) => valueSourceOf(id).members.filter((member) => member.encoded !== undefined).map((member) => ({ id, member })));
const jsonTypes = executionConfig.files.json_types;
const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x41, 0x0a]);

function element(leaf, sibling, value, reference) {
  return { path: "part.bin", [sibling]: value, [leaf]: reference };
}

async function filesRuntime(t) {
  const root = await mkdtemp(join(tmpdir(), "sweep-files-"));
  const files = join(root, "files");
  await mkdir(files);
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const service = fakeService(calls);
  const api = await corpusRuntime(t, async (url, init) => service(url, { ...init, body: init.body == null ? init.body : await new Response(init.body).text() }), { files_root: files });
  const call = async (id, input, from_file) => {
    const before = calls.length;
    const reply = await operationHandlers.operation_call(api, { id, input, wait_for_completion: false, ...(from_file === undefined ? {} : { from_file }) }, signal);
    return { reply, sent: calls.slice(before) };
  };
  return { api, files, call };
}

function positionsIn(descriptor, name, place = (value) => value, path = name) {
  const inside = descriptor.type === "array" && descriptor.items !== undefined ? positionsIn(descriptor.items, name, (value) => place([value]), `${path}[]`)
    : (descriptor.members ?? []).flatMap((member) => positionsIn(member, member.name, (value) => {
      const container = sample(descriptor, name);
      setDotted(container, member.name, value);
      return place(container);
    }, `${path}.${member.name}`));
  return [{ descriptor, name, place, path }, ...inside];
}

test("every input the corpus says a sibling encodes takes a file's bytes as base64 through the real executor when the sibling says so, and refuses them as text when it does not", async (t) => {
  const { api, files, call } = await filesRuntime(t);
  await writeFile(join(files, "part.bin"), bytes);
  assert.ok(encoded.length >= 90, `${encoded.length} inputs`);
  let sent = 0;
  const ungenerated = [];
  for (const { id, member } of encoded) {
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    const [list, leaf] = member.member.slice("body:".length).split("[].");
    const sibling = member.encoded.when.member.split("[].")[1];
    assert.ok(leaf !== undefined && sibling !== undefined, `${id}: ${member.member}`);
    const top = list.split(".")[0];
    const input = {};
    for (const slot of form.slots) if (slot.required && slot.server_owned !== true && slot.name !== top && !slot.name.startsWith(`${top}.`)) input[slot.key] = sampleFor(id, slot);
    const slot = form.slots.find((candidate) => candidate.location === "body" && candidate.name === list);
    assert.notEqual(slot, undefined, `${id}: no slot for ${list}`);
    const { reply: marked, sent: written } = await call(id, input, { [slot.key]: [element(leaf, sibling, member.encoded.when.values[0], { file: "part.bin" })] });
    const elsewhere = (marked.violations ?? []).length > 0 && marked.violations.every((violation) => violation.key !== slot.key);
    if (marked.error !== undefined && elsewhere) { ungenerated.push(id); continue; }
    assert.equal(marked.error, undefined, `${id}: ${JSON.stringify(marked.message ?? marked.violations ?? marked.error)}`);
    assert.equal(at(JSON.parse(written[0].body), list)[0][leaf], bytes.toString("base64"), id);
    const { reply: unmarked, sent: refused } = await call(id, input, { [slot.key]: [element(leaf, sibling, "SomethingElse", { file: "part.bin" })] });
    assert.match(String(unmarked.message ?? unmarked.error?.message), /not valid UTF-8 text|allowed/u, id);
    assert.deepEqual(refused, [], `${id}: the refused request was sent`);
    sent += 1;
  }
  assert.ok(sent >= encoded.length * 0.9, `${sent} of ${encoded.length} sent; a generated value did not fit another input of: ${ungenerated.join(", ")}`);
});

test("a list of notebook parts given as one file sends the same request as the same list written in the call", async (t) => {
  const { files, call } = await filesRuntime(t);
  const parts = ["notebook-content.ipynb", ".platform"].map((path) => ({ path, payload: Buffer.from(`content of ${path}`).toString("base64"), payloadType: "InlineBase64" }));
  await writeFile(join(files, "parts.json"), JSON.stringify(parts, null, 2));
  const id = "fabric/509";
  const input = { "path:workspaceId": "00000000-0000-4000-8000-000000000001", "body:displayName": "Loader", "body:definition.format": "ipynb" };
  const written = await call(id, { ...input, "body:definition.parts": parts });
  const filed = await call(id, input, { "body:definition.parts": { file: join(files, "parts.json") } });
  assert.equal(filed.reply.error, undefined, JSON.stringify(filed.reply));
  assert.deepEqual(JSON.parse(filed.sent[0].body).definition.parts, parts);
  assert.deepEqual(filed.sent, written.sent);
});

test("a file for any list, object, number or true/false in a request body gives the same request or the same refusal as its value written in the call, and a file for any other input is never read as JSON", corpusSweep, async (t) => {
  const { api, files, call } = await filesRuntime(t);
  const tally = Object.fromEntries([...jsonTypes, "root_list", "sent", "refused_alike", "text"].map((name) => [name, 0]));
  await writeFile(join(files, "text.txt"), "{ text");
  for (const id of liveOperations) {
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    const open = form.slots.filter((slot) => slot.server_owned !== true);
    const required = open.filter((slot) => slot.required);
    for (const slot of open.filter((candidate) => candidate.location === "body")) {
      const input = Object.fromEntries(required.filter((other) => other !== slot).map((other) => [other.key, sampleFor(id, other)]));
      for (const { descriptor, name, place, path } of positionsIn(slot.descriptor, slot.name)) {
        if (!jsonTypes.includes(descriptor.type)) {
          const { reply } = await call(id, input, { [slot.key]: place({ file: "text.txt" }) });
          assert.notEqual(reply.message ?? reply.error?.message, executionConfig.files.messages.not_json, `${id} ${path}`);
          tally.text += 1;
          continue;
        }
        const value = sample(descriptor, name);
        await writeFile(join(files, "value.json"), JSON.stringify(value));
        const written = await call(id, { ...input, [slot.key]: place(value) });
        const filed = await call(id, input, { [slot.key]: place({ file: "value.json" }) });
        assert.deepEqual(filed.sent, written.sent, `${id} ${path}: ${JSON.stringify(filed.reply)}`);
        assert.deepEqual([filed.reply.error?.code, filed.reply.violations], [written.reply.error?.code, written.reply.violations], `${id} ${path}`);
        assert.ok(!(filed.reply.violations ?? []).some((violation) => violation.path === path && violation.code === "wrong_type"), `${id} ${path}`);
        tally[descriptor.type] += 1;
        tally[filed.sent.length > 0 ? "sent" : "refused_alike"] += 1;
        if (slot.key === "body:$root") tally.root_list += 1;
      }
    }
  }
  t.diagnostic(JSON.stringify(tally));
  for (const name of [...jsonTypes, "root_list", "text"]) assert.ok(tally[name] > 0, JSON.stringify(tally));
  assert.ok(tally.sent > tally.refused_alike, JSON.stringify(tally));
});
