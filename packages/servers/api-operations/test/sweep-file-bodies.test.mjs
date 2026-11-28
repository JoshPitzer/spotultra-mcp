import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants } from "node:buffer";
import { appendFile, mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, liveOperations, sample, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { executionConfig, storageConfig } from "@spotultra/server-core";
import { settledRun } from "./support/runs.mjs";

const settings = executionConfig.settings;
const limits = settings.limits;
const local = storageConfig.local;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const content = (size, seed) => Buffer.from(Uint8Array.from({ length: size }, (_, index) => (index * 31 + seed) % 251));
const root = "body:$root";
const streamedWhole = 16 * 1048576;
const ordinary = 2899302;
const unbounded = 6 * 1048576 + 1;
const formerBodyLimit = 1048576;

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
    const streamed = init.body instanceof ReadableStream;
    const pieces = [];
    if (streamed) for await (const piece of init.body) pieces.push(Buffer.from(piece));
    const body = streamed ? Buffer.concat(pieces) : init.body === undefined ? undefined : Buffer.from(await new Response(init.body).arrayBuffer());
    calls.push({ id: target.id, body, streamed, largest_piece: Math.max(0, ...pieces.map((piece) => piece.length)), length: new Headers(init.headers).get("content-length") });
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
    if (slot !== undefined) found.push({ id, form, slot, limit: slot.descriptor.max_decoded_bytes });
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

function sizesFor(limit) {
  const sizes = [0, 1, 1000, limits.result_max_bytes, formerBodyLimit - 1, formerBodyLimit, formerBodyLimit + 1, ordinary];
  if (limit === undefined) return [...sizes, unbounded];
  const within = sizes.filter((size) => size <= limit);
  return [...new Set(limit <= streamedWhole ? [...within, limit - 1, limit] : within)];
}

test("every operation whose request body is the content of a file streams the file from disk at every size up to the size Microsoft documents for it, and at any size where Microsoft documents none; it shows the file for review by path, size and SHA-256 and never by content, sends exactly its bytes with their length, and refuses a file over a documented size with its size and the limit before reading it", async (t) => {
  const files = await folder(t);
  const calls = [];
  const target = {};
  const api = await corpusRuntime(t, accepting(calls, target), { files_root: files });
  const operations = await wholeBodyOperations(api);
  const tally = { operations: operations.length, documented_by_microsoft: 0, no_documented_size: 0, accepted: 0, past_the_general_body_limit: 0, refused: 0 };
  assert.ok(operations.length >= 9, `${operations.length} operations`);
  for (const { id, form, slot, limit } of operations) {
    if (limit === undefined) tally.no_documented_size += 1; else tally.documented_by_microsoft += 1;
    for (const size of sizesFor(limit)) {
      const name = `${id.replace("/", "-")}-${size}.whl`;
      const bytes = content(size, size);
      await writeFile(join(files, name), bytes);
      const before = calls.length;
      const composed = await operationHandlers.operation_compose(api, { id, operation_sha256: form.operation_sha256, input: given(form), from_file: { [root]: referenceFor(slot, name) } }, signal);
      assert.equal(composed.error, undefined, `${id} ${size}: ${JSON.stringify(composed.violations ?? composed.error)}`);
      assert.deepEqual(composed.request.body.data, { file: name, bytes: size, sha256: sha256(bytes), file_bytes: size, file_sha256: sha256(bytes) }, `${id} ${size}`);
      assert.equal(composed.request.body.decoded_bytes ?? size, size, `${id} ${size}`);
      if (size >= 1000) assert.ok(!JSON.stringify(composed).includes(bytes.toString("base64").slice(0, 200)), `${id} ${size}: the review holds the content`);
      target.id = id;
      const sent = await operationHandlers.operation_send(api, { digest: composed.digest }, signal);
      assert.equal(sent.outcome, "completed", `${id} ${size}: ${JSON.stringify(sent)}`);
      assert.equal(calls.length, before + 1, `${id} ${size}`);
      const wire = calls.at(-1);
      assert.ok(wire.streamed, `${id} ${size}: the body was not streamed`);
      assert.ok(wire.largest_piece <= local.chunk_bytes, `${id} ${size}: a piece of ${wire.largest_piece} bytes was held`);
      assert.equal(wire.length, String(wire.body.length), `${id} ${size}`);
      assert.equal(composed.request.headers["Content-Length"], wire.length, `${id} ${size}`);
      if (slot.descriptor.input_transport === undefined) assert.ok(wire.body.equals(bytes), `${id} ${size}: the bytes sent are not the file's`);
      else assert.ok(wire.body.includes(Buffer.concat([Buffer.from("\r\n\r\n"), bytes, Buffer.from("\r\n--")])), `${id} ${size}: the part sent is not the file's bytes`);
      tally.accepted += 1;
      if (size > formerBodyLimit) tally.past_the_general_body_limit += 1;
      await rm(join(files, name));
    }
    if (limit === undefined) continue;
    const past = `${id.replace("/", "-")}-past.whl`;
    await writeFile(join(files, past), "");
    await truncate(join(files, past), limit + 1);
    const before = calls.length;
    const refused = await operationHandlers.operation_compose(api, { id, operation_sha256: form.operation_sha256, input: given(form), from_file: { [root]: referenceFor(slot, past) } }, signal);
    assert.equal(refused.error?.code, "file_too_large", `${id}: ${JSON.stringify(refused.error)}`);
    assert.deepEqual([refused.slot, refused.file, refused.bytes, refused.limit], [root, past, limit + 1, limit], id);
    assert.equal(calls.length, before, id);
    tally.refused += 1;
    await rm(join(files, past));
  }
  t.diagnostic(JSON.stringify(tally));
  assert.ok(tally.documented_by_microsoft >= 7 && tally.no_documented_size >= 2 && tally.refused === tally.documented_by_microsoft && tally.past_the_general_body_limit >= 14, JSON.stringify(tally));
});

test("a file that changed after it was shown for review is not sent: a changed size stops the request before it starts, changed content of the same size leaves the request incomplete", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const files = await folder(t);
  const calls = [];
  const target = {};
  const received = [];
  const api = await corpusRuntime(t, async (url, init) => {
    if (init.method === "GET" || target.id === undefined) return fakeService()(url, init);
    try { received.push(Buffer.from(await new Response(init.body).arrayBuffer()).length); }
    catch (error) { received.push("incomplete"); throw error; }
    return accepting(calls, target)(url, { ...init, body: undefined });
  }, { files_root: files });
  for (const { id, form, slot } of await wholeBodyOperations(api)) {
    const name = `${id.replace("/", "-")}.whl`;
    const compose = async () => {
      await writeFile(join(files, name), content(3000, 1));
      return operationHandlers.operation_compose(api, { id, operation_sha256: form.operation_sha256, input: given(form), from_file: { [root]: referenceFor(slot, name) } }, signal);
    };
    target.id = id;
    const grown = await compose();
    now += 86400000;
    await appendFile(join(files, name), "more");
    const first = await operationHandlers.operation_send(api, { digest: grown.digest }, signal);
    assert.deepEqual([first.error?.code, first.requests_attempted], ["file_changed", 0], `${id}: ${JSON.stringify(first)}`);
    const rewritten = await compose();
    now += 86400000;
    await writeFile(join(files, name), content(3000, 2));
    const second = await operationHandlers.operation_send(api, { digest: rewritten.digest }, signal);
    assert.equal(second.error?.code, "file_changed", `${id}: ${JSON.stringify(second)}`);
    assert.equal(received.at(-1), "incomplete", id);
    assert.match(JSON.stringify(second), /changed after it was shown for review/u);
  }
  assert.equal(calls.length, 0);
});

test("where no size is documented the service decides: its refusal of a file for size is reported with its status, code and message", async (t) => {
  const files = await folder(t);
  const api = await corpusRuntime(t, async (url, init) => {
    if (init.method === "GET") return fakeService()(url, init);
    return new Response(JSON.stringify({ error: { code: "RequestBodyTooLarge", message: "The request body is too large and exceeds the maximum permissible limit." } }), { status: 413, headers: { "content-type": "application/json" } });
  }, { files_root: files });
  await writeFile(join(files, "big.whl"), content(unbounded, 4));
  let refused = 0;
  for (const { id, form, slot, limit } of await wholeBodyOperations(api)) {
    if (limit !== undefined) continue;
    const composed = await operationHandlers.operation_compose(api, { id, operation_sha256: form.operation_sha256, input: given(form), from_file: { [root]: referenceFor(slot, "big.whl") } }, signal);
    assert.equal(composed.error, undefined, `${id}: ${JSON.stringify(composed.error)}`);
    const sent = await operationHandlers.operation_send(api, { digest: composed.digest }, signal);
    assert.deepEqual([sent.error?.code, sent.http_status, sent.error_code, sent.error_message], ["api_error_response", 413, "RequestBodyTooLarge", "The request body is too large and exceeds the maximum permissible limit."], `${id}: ${JSON.stringify(sent)}`);
    refused += 1;
  }
  assert.ok(refused >= 2, `${refused}`);
});

test("content given in the call for such a body is shown whole only when short, and by size and SHA-256 above the configured length; it is bounded only by the size Microsoft documents, with its size and the limit named", async (t) => {
  const files = await folder(t);
  const calls = [];
  const api = await corpusRuntime(t, accepting(calls, {}), { files_root: files });
  for (const { id, form, slot } of (await wholeBodyOperations(api)).filter((entry) => entry.slot.descriptor.input_transport === undefined)) {
    const short = content(12, 3).toString("base64");
    const long = content(limits.requests.display_max_text_bytes, 5).toString("base64");
    const compose = (data) => operationHandlers.operation_compose(api, { id, operation_sha256: form.operation_sha256, input: { ...given(form), [root]: data } }, signal);
    assert.equal((await compose(short)).request?.body.data, short, id);
    assert.deepEqual((await compose(long)).request?.body.data, { bytes: long.length, sha256: sha256(long) }, id);
    const bound = slot.descriptor.max_decoded_bytes;
    if (bound === undefined || Math.ceil((bound + 1) / 3) * 4 > constants.MAX_STRING_LENGTH) {
      const past = await compose(content(formerBodyLimit + 1, 9).toString("base64"));
      assert.equal(past.error, undefined, id);
      assert.equal(past.request.body.decoded_bytes ?? formerBodyLimit + 1, formerBodyLimit + 1, id);
    } else {
      const over = await compose(Buffer.alloc(bound + 1, 9).toString("base64"));
      assert.equal(over.error?.code, "request_binary_limit", id);
      assert.deepEqual(over.violations, [{ key: root, path: "$root", code: "constraint_violated", bound: "max_decoded_bytes", actual: bound + 1, limit: bound }], id);
    }
    assert.equal(slot.descriptor.input_encoding, "base64", id);
  }
  assert.equal(calls.length, 0);
});

test("a file for an input the corpus says a sibling encodes is streamed into the request as base64 at any size, past the limits on a value given in the call; no size of Spotultra's own refuses it", async (t) => {
  const files = await folder(t);
  const sent = [];
  const api = await corpusRuntime(t, async (url, init) => {
    if (init.method !== "GET") { sent.push({ text: await new Response(init.body).text(), streamed: init.body instanceof ReadableStream, length: new Headers(init.headers).get("content-length") }); return fakeService()(url, { ...init, body: undefined }); }
    return fakeService()(url, init);
  }, { files_root: files });
  const sizes = [0, 1, 2, 1000, limits.result_max_bytes, formerBodyLimit, ordinary, unbounded];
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
    const first = await compose("part-3.bin");
    if (first.error !== undefined) continue;
    for (const [index, size] of sizes.entries()) {
      const bytes = content(size, index);
      const encoded = bytes.toString("base64");
      const composed = index === 3 ? first : await compose(`part-${index}.bin`);
      assert.equal(composed.error, undefined, `${id} ${size}: ${JSON.stringify(composed.violations ?? composed.error)}`);
      const shown = list.split(".").reduce((value, key) => value?.[key], composed.request.body)[0][leaf];
      assert.deepEqual(shown, { file: `part-${index}.bin`, bytes: encoded.length, sha256: sha256(encoded), file_bytes: size, file_sha256: sha256(bytes) }, `${id} ${size}`);
      const before = sent.length;
      await operationHandlers.operation_send(api, { digest: composed.digest }, signal);
      assert.equal(sent.length, before + 1, `${id} ${size}`);
      const wire = sent.at(-1);
      assert.ok(wire.streamed && wire.length === String(Buffer.byteLength(wire.text)) && wire.length === composed.request.headers["Content-Length"], `${id} ${size}`);
      assert.equal(list.split(".").reduce((value, key) => value?.[key], JSON.parse(wire.text))[0][leaf], encoded, `${id} ${size}`);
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
  const whole = await wholeBodyOperations(api);
  const direct = whole.filter((entry) => entry.slot.descriptor.input_transport === undefined);
  let planned = 0;
  for (const { id } of direct) {
    const bare = await operationHandlers.operation_plan(api, { goal: { operations: [id], need: { said: "generated" } }, answers: {} });
    const question = bare.questions.find((entry) => entry.ref === `g1/${root}`);
    assert.notEqual(question?.answer_forms.file, undefined, `${id}: ${JSON.stringify(question)}`);
    planned += 1;
  }
  assert.ok(planned === direct.length && planned >= 8, `${planned} of ${direct.length}`);
  const { id, limit } = direct.find((entry) => contractOf(entry.id).body.inline_binary === undefined && entry.slot.descriptor.max_decoded_bytes !== undefined);
  target.id = id;
  const sizes = { "empty.csv": 0, "small.csv": 1000, "middle.csv": limits.result_max_bytes, "old.csv": formerBodyLimit + 1, "ordinary.csv": ordinary };
  for (const [name, size] of Object.entries(sizes)) await writeFile(join(files, name), content(size, size));
  await writeFile(join(files, "large.csv"), "");
  await truncate(join(files, "large.csv"), limit + 1);
  const plan = async (names) => answered(api, names.map(() => id), { set: false, preset: Object.fromEntries(names.map((name, index) => [`g${index + 1}/${root}`, { from: "person", said: `upload ${names.join(", ")}`, file: name }])) });
  const within = Object.keys(sizes);
  const made = await plan(within);
  assert.equal(made.refusal, undefined, made.refusal?.message);
  assert.ok(made.plan.runnable, JSON.stringify(made.plan.questions));
  const waiting = await settledRun(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.stop));
  assert.equal(calls.length, 0);
  const shown = waiting.confirmation.writes.map((write) => write.shown[0].body.data);
  assert.deepEqual(shown, within.map((name) => { const bytes = content(sizes[name], sizes[name]); return { file: name, bytes: bytes.length, sha256: sha256(bytes), file_bytes: bytes.length, file_sha256: sha256(bytes) }; }));
  const done = await settledRun(api, { run_id: waiting.run_id, confirm: waiting.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.deepEqual(calls.map((call) => [call.streamed, sha256(call.body)]), within.map((name) => [true, sha256(content(sizes[name], sizes[name]))]));
  calls.length = 0;
  const over = await plan(["small.csv", "large.csv", "empty.csv"]);
  assert.ok(over.plan.runnable, JSON.stringify(over.plan.questions));
  const stopped = await settledRun(api, { plan_sha256: over.plan.plan_sha256, goal: over.goal, answers: over.answers }, signal);
  assert.equal(stopped.status, "stopped", JSON.stringify(stopped.confirmation));
  assert.equal(stopped.stop.reason, "compose_refused");
  assert.deepEqual([stopped.stop.facts.error.code, stopped.stop.facts.error.file, stopped.stop.facts.error.bytes, stopped.stop.facts.error.limit], ["file_too_large", "large.csv", limit + 1, limit]);
  assert.equal(calls.length, 0);
});
