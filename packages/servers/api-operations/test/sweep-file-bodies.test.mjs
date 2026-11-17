import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, liveOperations, sample, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

const settings = JSON.parse(readFileSync(new URL("../config/execution/settings.json", import.meta.url), "utf8"));
const local = JSON.parse(readFileSync(new URL("../config/storage/local.json", import.meta.url), "utf8"));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const content = (size, seed) => Buffer.from(Uint8Array.from({ length: size }, (_, index) => (index * 31 + seed) % 251));
const root = "body:$root";

async function folder(t) {
  const base = await mkdtemp(join(tmpdir(), "sweep-file-bodies-"));
  const files = join(base, "files");
  await mkdir(files);
  t.after(() => rm(base, { recursive: true, force: true }));
  return files;
}

function accepting(calls, target) {
  return async (url, init) => {
    if (init.method === "GET" || target.id === undefined) return fakeService()(url, init);
    calls.push({ id: target.id, body: init.body === undefined ? undefined : Buffer.from(init.body) });
    const variant = contractOf(target.id).response.variants[0];
    const headers = Object.fromEntries((variant.headers?.members ?? []).filter((member) => member.always_present === true).map((member) => [member.name, member.format === "byte" ? "AAAAAAAAAAA=" : "x"]));
    return new Response(null, { status: variant.status, headers });
  };
}

async function wholeBodyOperations(api) {
  const found = [];
  for (const id of liveOperations) {
    if (contractOf(id).body?.root?.format !== "binary") continue;
    const form = await operationHandlers.operation_form(api, { id });
    const slot = form.slots.find((candidate) => candidate.key === root && candidate.server_owned !== true);
    if (slot !== undefined) found.push({ id, form, slot });
  }
  return found;
}

function given(form) {
  const input = {};
  for (const slot of form.slots) if (slot.required && slot.server_owned !== true && slot.location !== "body") input[slot.key] = sample(slot.descriptor, slot.name);
  return input;
}

function referenceFor(slot, file) {
  if (slot.descriptor.input_transport === undefined) return { file };
  return { filename: file, content_type: slot.descriptor.content_type, encoding: slot.descriptor.input_encoding, data: { file } };
}

test("every operation whose request body is the content of a file takes the file by reference at every size up to its limit, shows it for review by path, size and SHA-256 and never by content, sends exactly its bytes, and refuses a larger file with its size and the limit before anything is sent", async (t) => {
  const files = await folder(t);
  const calls = [];
  const target = {};
  const api = await corpusRuntime(t, accepting(calls, target), { files_root: files });
  const operations = await wholeBodyOperations(api);
  const tally = { operations: operations.length, raw: 0, bounded_by_contract: 0, accepted: 0, refused: 0 };
  assert.ok(operations.length >= 9, `${operations.length} operations`);
  for (const { id, form, slot } of operations) {
    const limit = slot.descriptor.max_decoded_bytes ?? settings.limits.requests.max_body_bytes;
    if (slot.descriptor.max_decoded_bytes === undefined) tally.raw += 1; else tally.bounded_by_contract += 1;
    assert.ok(limit <= local.max_bytes - 1, `${id}: the file reader reads past the limit`);
    const sizes = [...new Set([0, 1, 1000, Math.min(limit, settings.limits.result_max_bytes), limit - 1, limit, limit + 1, local.max_bytes])];
    for (const size of sizes) {
      const name = `${id.replace("/", "-")}-${size}.whl`;
      const bytes = content(size, size);
      await writeFile(join(files, name), bytes);
      const before = calls.length;
      const composed = await operationHandlers.operation_compose(api, { id, operation_sha256: form.operation_sha256, input: given(form), from_file: { [root]: referenceFor(slot, name) } }, signal);
      if (size > limit) {
        assert.equal(composed.error?.code, "request_binary_limit", `${id} ${size}`);
        assert.deepEqual(composed.violations, [{ key: root, path: "$root", code: "constraint_violated", bound: "max_decoded_bytes", actual: size, limit }], `${id} ${size}`);
        assert.equal(calls.length, before, `${id} ${size}`);
        tally.refused += 1;
        continue;
      }
      assert.equal(composed.error, undefined, `${id} ${size}: ${JSON.stringify(composed.violations ?? composed.error)}`);
      const encoded = bytes.toString("base64");
      assert.deepEqual(composed.request.body.data, { file: name, bytes: encoded.length, sha256: sha256(encoded), file_bytes: size, file_sha256: sha256(bytes) }, `${id} ${size}`);
      if (composed.request.body.decoded_bytes !== undefined) assert.equal(composed.request.body.decoded_bytes, size, `${id} ${size}`);
      if (size >= 1000) assert.ok(!JSON.stringify(composed).includes(encoded.slice(0, 200)), `${id} ${size}: the review holds the content`);
      target.id = id;
      const sent = await operationHandlers.operation_send(api, { digest: composed.digest }, signal);
      assert.equal(sent.outcome, "completed", `${id} ${size}: ${JSON.stringify(sent)}`);
      assert.equal(calls.length, before + 1, `${id} ${size}`);
      const wire = calls.at(-1);
      if (slot.descriptor.input_transport === undefined) assert.ok(wire.body.equals(bytes), `${id} ${size}: the bytes sent are not the file's`);
      else assert.ok(wire.body.includes(Buffer.concat([Buffer.from("\r\n\r\n"), bytes, Buffer.from("\r\n--")])), `${id} ${size}: the part sent is not the file's bytes`);
      tally.accepted += 1;
    }
    const past = `${id.replace("/", "-")}-past.whl`;
    await writeFile(join(files, past), content(local.max_bytes + 1, 7));
    const unread = await operationHandlers.operation_compose(api, { id, operation_sha256: form.operation_sha256, input: given(form), from_file: { [root]: referenceFor(slot, past) } }, signal);
    assert.equal(unread.error?.code, "file_reference_invalid", id);
    await rm(join(files, past));
  }
  t.diagnostic(JSON.stringify(tally));
  assert.ok(tally.raw >= 5 && tally.bounded_by_contract >= 4, JSON.stringify(tally));
});

test("content given in the call for such a body is shown whole only when short, and by size and SHA-256 above the configured length", async (t) => {
  const files = await folder(t);
  const calls = [];
  const target = {};
  const api = await corpusRuntime(t, accepting(calls, target), { files_root: files });
  for (const { id, form, slot } of (await wholeBodyOperations(api)).filter((entry) => entry.slot.descriptor.input_transport === undefined)) {
    const short = content(12, 3).toString("base64");
    const long = content(settings.limits.requests.display_max_text_bytes, 5).toString("base64");
    const shown = async (data) => (await operationHandlers.operation_compose(api, { id, operation_sha256: form.operation_sha256, input: { ...given(form), [root]: data } }, signal)).request?.body.data;
    assert.equal(await shown(short), short, id);
    assert.deepEqual(await shown(long), { bytes: long.length, sha256: sha256(long) }, id);
    assert.equal(slot.descriptor.input_encoding, "base64", id);
  }
  assert.equal(calls.length, 0);
});

test("a file for an input the corpus says a sibling encodes is sent as base64 at every size its input takes, and a larger one is refused with its size and the limit", async (t) => {
  const files = await folder(t);
  const calls = [];
  const sent = [];
  const api = await corpusRuntime(t, async (url, init) => { if (init.method !== "GET" && typeof init.body === "string") sent.push(init.body); return fakeService(calls)(url, init); }, { files_root: files });
  const limit = settings.limits.requests.max_value_bytes;
  const fits = Math.floor((limit - 4096) / 4) * 3;
  const sizes = [0, 1000, settings.limits.result_max_bytes, fits, limit, local.max_bytes];
  for (const [index, size] of sizes.entries()) await writeFile(join(files, `part-${index}.bin`), content(size, index));
  let proven = 0;
  for (const id of liveOperations) {
    const member = valueSourceOf(id).members.find((entry) => entry.encoded !== undefined && entry.member.split("[].").length === 2);
    if (member === undefined) continue;
    const form = await operationHandlers.operation_form(api, { id });
    const [list, leaf] = member.member.slice("body:".length).split("[].");
    const sibling = member.encoded.when.member.split("[].")[1];
    const top = list.split(".")[0];
    const input = {};
    for (const slot of form.slots) if (slot.required && slot.server_owned !== true && slot.name !== top && !slot.name.startsWith(`${top}.`)) input[slot.key] = sample(slot.descriptor, slot.name);
    const slot = form.slots.find((candidate) => candidate.location === "body" && candidate.name === list);
    const compose = (file) => operationHandlers.operation_compose(api, { id, operation_sha256: form.operation_sha256, input, from_file: { [slot.key]: [{ path: "part.bin", [sibling]: member.encoded.when.values[0], [leaf]: { file } }] } }, signal);
    const first = await compose("part-1.bin");
    if (first.error !== undefined) continue;
    for (const [index, size] of sizes.entries()) {
      const bytes = content(size, index);
      const encoded = bytes.toString("base64");
      const composed = index === 1 ? first : await compose(`part-${index}.bin`);
      if (size > fits) {
        assert.equal(composed.error?.code, "compose_refused", `${id} ${size}`);
        const violation = composed.violations.find((entry) => entry.bound === "max_value_bytes");
        assert.ok(violation !== undefined && violation.limit === limit && violation.actual > limit, `${id} ${size}: ${JSON.stringify(composed.violations)}`);
        continue;
      }
      assert.equal(composed.error, undefined, `${id} ${size}: ${JSON.stringify(composed.violations ?? composed.error)}`);
      const shown = list.split(".").reduce((value, key) => value?.[key], composed.request.body)[0][leaf];
      assert.deepEqual(shown, { file: `part-${index}.bin`, bytes: encoded.length, sha256: sha256(encoded), file_bytes: size, file_sha256: sha256(bytes) }, `${id} ${size}`);
      const before = sent.length;
      await operationHandlers.operation_send(api, { digest: composed.digest }, signal);
      assert.equal(sent.length, before + 1, `${id} ${size}`);
      assert.equal(list.split(".").reduce((value, key) => value?.[key], JSON.parse(sent.at(-1)))[0][leaf], encoded, `${id} ${size}`);
    }
    proven += 1;
    if (proven === 3) break;
  }
  assert.equal(proven, 3);
});

test("a plan takes a file for a body that is the content of a file; a run over several files shows each by path, size and SHA-256 before anything is sent, sends each file's bytes once confirmed, and sends none of them when one is larger than its limit", async (t) => {
  const files = await folder(t);
  const calls = [];
  const target = {};
  const api = await corpusRuntime(t, accepting(calls, target), { files_root: files });
  const limit = settings.limits.requests.max_body_bytes;
  const sizes = { "empty.csv": 0, "small.csv": 1000, "middle.csv": settings.limits.result_max_bytes, "full.csv": limit, "large.csv": limit + 1 };
  for (const [name, size] of Object.entries(sizes)) await writeFile(join(files, name), content(size, size));
  const whole = await wholeBodyOperations(api);
  const raw = whole.filter((entry) => entry.slot.descriptor.max_decoded_bytes === undefined);
  const direct = whole.filter((entry) => entry.slot.descriptor.input_transport === undefined);
  let planned = 0;
  for (const { id } of direct) {
    const bare = await operationHandlers.operation_plan(api, { goal: { operations: [id], need: { said: "generated" } }, answers: {} });
    const question = bare.questions.find((entry) => entry.ref === `g1/${root}`);
    assert.notEqual(question?.answer_forms.file, undefined, `${id}: ${JSON.stringify(question)}`);
    planned += 1;
  }
  assert.ok(planned === direct.length && planned >= 8, `${planned} of ${direct.length}`);
  const id = raw[0].id;
  target.id = id;
  const plan = async (names) => answered(api, names.map(() => id), { set: false, preset: Object.fromEntries(names.map((name, index) => [`g${index + 1}/${root}`, { from: "person", said: `upload ${names.join(", ")}`, file: name }])) });
  const within = ["empty.csv", "small.csv", "middle.csv", "full.csv"];
  const made = await plan(within);
  assert.equal(made.refusal, undefined, made.refusal?.message);
  assert.ok(made.plan.runnable, JSON.stringify(made.plan.questions));
  const waiting = await operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.stop));
  assert.equal(calls.length, 0);
  const shown = waiting.confirmation.writes.map((write) => write.shown[0].body.data);
  assert.deepEqual(shown, within.map((name) => { const bytes = content(sizes[name], sizes[name]); const encoded = bytes.toString("base64"); return { file: name, bytes: encoded.length, sha256: sha256(encoded), file_bytes: bytes.length, file_sha256: sha256(bytes) }; }));
  const done = await operationHandlers.operation_run(api, { run_id: waiting.run_id, confirm: waiting.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.deepEqual(calls.map((call) => sha256(call.body)), within.map((name) => sha256(content(sizes[name], sizes[name]))));
  calls.length = 0;
  const over = await plan(["small.csv", "large.csv", "empty.csv"]);
  assert.ok(over.plan.runnable, JSON.stringify(over.plan.questions));
  const stopped = await operationHandlers.operation_run(api, { plan_sha256: over.plan.plan_sha256, goal: over.goal, answers: over.answers }, signal);
  assert.equal(stopped.status, "stopped", JSON.stringify(stopped.confirmation));
  assert.equal(stopped.stop.reason, "compose_refused");
  assert.deepEqual(stopped.stop.facts.error.violations, [{ key: root, path: "$root", code: "constraint_violated", bound: "max_decoded_bytes", actual: limit + 1, limit }]);
  assert.equal(calls.length, 0);
});
