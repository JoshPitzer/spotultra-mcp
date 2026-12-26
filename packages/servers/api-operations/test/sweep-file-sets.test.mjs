import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const local = new URL("../../../server-core/dist/src/storage/local.js", import.meta.url).href;
const { createFileReader } = await import(local);
const fixtures = new Map();
mock.module(local, { namedExports: { createFileReader: (path) => fixtures.get(path) ?? createFileReader(path) } });
const { executionConfig } = await import("@spotultra/server-core");
const { createApiOperationsRuntime } = await import("./support/runtime.mjs");
const { operationHandlers } = await import("../dist/src/server/operations.js");
const { connectApiOperations, decodeToolText } = await import("./support/public-api.mjs");
const { running, settledRun, tableRows, writeRows } = await import("./support/runs.mjs");
const { questionOf, questionsOf } = await import("./support/plan-groups.mjs");
const { context, corpusRoot, signal } = await import("./support/corpus.mjs");
const { answered } = await import("./support/driver.mjs");
const { contractOf, guid, liveOperations } = await import("./support/generate.mjs");
const { fakeService } = await import("./support/service.mjs");

const runs = JSON.parse(readFileSync(new URL("../config/runs/limits.json", import.meta.url), "utf8"));
const { authentication_block_bytes: blockBytes } = executionConfig.files;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const content = (size, seed) => Buffer.from(Uint8Array.from({ length: size }, (_, index) => (index * 31 + seed) % 251));
const root = "g1/body:$root";
const upload = "onelake/15";

function folder(files, options = {}) {
  const data = new Map(Object.entries(files));
  const revisions = new Map();
  const find = async (path) => {
    if (!data.has(path)) throw new Error("File missing or outside fixture");
    const value = data.get(path);
    return { path, destination: path, location: path, bytes: typeof value === "number" ? value : Buffer.byteLength(value), revision: revisions.get(path) ?? "original" };
  };
  const reader = {
    find,
    async *list(directory) {
      if (directory === ".." || directory.startsWith("../") || directory.startsWith("/")) throw new Error("Outside fixture");
      for (const path of [...data.keys()].reverse()) {
        if (directory !== "." && !path.startsWith(directory + "/")) continue;
        yield await find(path);
      }
    },
    async *chunks(location, signal, start, expectedRevision) {
      if (expectedRevision !== undefined) assert.equal((await find(location)).revision, expectedRevision);
      const value = data.get(location);
      if (options.chunks) yield* options.chunks(location, signal, value, start);
      else yield Buffer.from(value).subarray(start ?? 0);
    },
  };
  return { reader, data, revisions };
}

async function corpusRuntime(t, fetch, { files_root }) {
  const downloads = await mkdtemp(join(tmpdir(), "file-set-downloads-"));
  fixtures.set(downloads, files_root.reader);
  t.after(async () => { fixtures.delete(downloads); await rm(downloads, { recursive: true, force: true }); });
  const api = await createApiOperationsRuntime({
    corpus_root: corpusRoot,
    downloads_root: downloads,
    files_root: files_root.reader === undefined ? files_root : downloads,
    invocation: async () => context,
    credentials: { acquire: async () => "test-token" },
    fetch,
  });
  t.after(() => api.close());
  return api;
}

async function publicTools(t, api) {
  const client = await connectApiOperations(t, api, { name: "file-set-test", version: "0.0.0" });
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    const payload = decodeToolText(result);
    if (result.isError) throw Object.assign(new Error(result.content[0].text), { code: payload.error?.code ?? payload.code });
    if (name !== runTool || payload.status !== running || args.read !== undefined || args.status !== undefined) return payload;
    await api.runner.idle();
    return call(name, { run_id: payload.run_id, status: true });
  };
  return call;
}

function uploadSuccess() {
  const variant = contractOf(upload).response.variants[0];
  return new Response(null, { status: variant.status, headers: Object.fromEntries((variant.headers?.members ?? []).filter((member) => member.always_present === true).map((member) => [member.name, "AAAAAAAAAAA="])) });
}

function service(calls, refuse = () => false, message = "The specified path exists.") {
  return async (url, init) => {
    if (init.method === "GET") return fakeService()(url, init);
    const target = new URL(url);
    const path = decodeURIComponent(target.pathname).split("/").slice(3).join("/");
    const body = Buffer.from(await new Response(init.body).arrayBuffer());
    calls.push({ path, body, target: target.href, headers: new Headers(init.headers), streamed: init.body instanceof ReadableStream });
    if (target.host === contractOf("fabric/258").host) return fakeService()(url, init);
    if (refuse(path)) return new Response(JSON.stringify({ error: { code: "PathConflict", message } }), { status: 409, headers: { "content-type": "application/json" } });
    return uploadSuccess();
  };
}

function planFor(api, set, extra = {}) {
  return answered(api, [upload], { set: false, preset: { [root]: { set }, "g1/path_parameters:itemRelativePath": { from_record: { set: root, member: "path" } }, ...extra } });
}

const run = (api, made) => settledRun(api, { goal: made.goal, answers: made.answers }, signal);
const confirm = (api, waiting, digest = waiting.confirmation.digest) => settledRun(api, { run_id: waiting.run_id, confirm: digest }, signal);

test("every input of a goal operation that takes a file's bytes as the whole body offers a set of files, and the other inputs of the operation then take a value of each file", async (t) => {
  const api = await corpusRuntime(t, service([]), { files_root: folder({ "a.csv": "a" }) });
  let offered = 0;
  let taking = 0;
  for (const id of liveOperations) {
    const body = contractOf(id).body;
    if (body?.root?.format !== "binary" || body.inline_multipart_file !== undefined) continue;
    const bare = await operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers: {} });
    const question = questionOf(bare, root);
    if (question === undefined) continue;
    assert.equal(question.form.set_of_files, true, id);
    const set = await operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers: { [root]: { set: { folder: "data" } } } });
    const other = questionsOf(set).find((entry) => entry.form.from_record !== undefined);
    if (other !== undefined) { assert.deepEqual(other.form.from_record, { set: root, members: ["path", "name", "folder", "bytes"] }, id); taking += 1; }
    offered += 1;
  }
  assert.ok(offered >= 7 && taking >= 4, `${offered} offered, ${taking} with another input that takes a value of each file`);
});

test("a folder of files is sent in one run, one request for each file: the confirmation lists every file by path, size and SHA-256 before anything is sent, and each file's bytes go to the place taken from its own path", async (t) => {
  const files = {};
  for (let index = 0; index < 70; index += 1) files[`Files/crm/${index % 7 === 0 ? "archive/" : ""}table-${String(index).padStart(2, "0")}.csv`] = content(index === 3 ? 0 : index === 5 ? 1048576 + 5 : 900 + index, index);
  files["Files/other/left.csv"] = content(10, 1);
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: folder(files) });
  const made = await planFor(api, { folder: "Files/crm" });
  assert.equal(made.refusal, undefined, made.refusal?.message);
  assert.ok(made.plan.runnable, JSON.stringify(made.plan.questions));
  const waiting = await run(api, made);
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.error));
  assert.equal(calls.length, 0);
  const expected = Object.keys(files).filter((path) => path.startsWith("Files/crm/")).sort();
  assert.equal(expected.length, 70);
  assert.equal(waiting.confirmation.requests, 70);
  assert.equal(writeRows(waiting).length, runs.max_shown_writes);
  assert.deepEqual(waiting.confirmation.files, expected.map((path) => ({ file: path, bytes: files[path].length, sha256: sha256(files[path]) })));
  const done = await confirm(api, waiting);
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(calls.map((call) => [call.path, call.streamed, sha256(call.body)]), expected.map((path) => [path, true, sha256(files[path])]));
});

test("a folder outside the default one is sent under its own name, and the confirmation shows each file's full path", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "file-set-home-"));
  const elsewhere = await mkdtemp(join(tmpdir(), "file-set-elsewhere-"));
  t.after(() => Promise.all([home, elsewhere].map((path) => rm(path, { recursive: true, force: true }))));
  await mkdir(join(elsewhere, "exports", "deep"), { recursive: true });
  for (const path of ["exports/a.csv", "exports/deep/b.csv"]) await writeFile(join(elsewhere, path), path);
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: home });
  const waiting = await run(api, await planFor(api, { folder: join(elsewhere, "exports") }));
  assert.deepEqual(waiting.confirmation?.files.map((entry) => entry.file), ["exports/a.csv", "exports/deep/b.csv"].map((path) => join(elsewhere, path)), JSON.stringify(waiting.error));
  assert.equal((await confirm(api, waiting)).status, "completed");
  assert.deepEqual(calls.map((call) => [call.path, String(call.body)]), [["exports/a.csv", "exports/a.csv"], ["exports/deep/b.csv", "exports/deep/b.csv"]]);
});

test("files named one by one are a set too; a file that is not there stops the run before anything is sent, and so does a folder without files", async (t) => {
  const calls = [];
  const home = folder({ "one.csv": content(100, 1), "two.csv": content(200, 2), "three.csv": content(300, 3) });
  const api = await corpusRuntime(t, service(calls), { files_root: home });
  const named = await planFor(api, { files: ["one.csv", "three.csv"] });
  const waiting = await run(api, named);
  assert.deepEqual(waiting.confirmation?.files.map((entry) => entry.file), ["one.csv", "three.csv"], JSON.stringify(waiting.error));
  assert.equal((await confirm(api, waiting)).status, "completed");
  assert.deepEqual(calls.map((call) => call.path), ["one.csv", "three.csv"]);
  calls.length = 0;
  const absent = await run(api, await planFor(api, { files: ["one.csv", "four.csv"] }));
  assert.deepEqual([absent.status, absent.error?.code], ["stopped", "files_unavailable"], JSON.stringify(absent.error));
  const outside = await run(api, await planFor(api, { folder: "../elsewhere" }));
  assert.deepEqual([outside.status, outside.error?.code], ["stopped", "files_unavailable"], JSON.stringify(outside.error));
  const none = await run(api, await planFor(api, { folder: "empty" }));
  assert.deepEqual([none.status, none.error?.code], ["stopped", "empty_set"], JSON.stringify(none.error));
  assert.equal(calls.length, 0);
});

test("a deterministic service refusal stops the send and the operation size limit stops the entire review", async (t) => {
  const calls = [];
  const limit = contractOf(upload).body.inline_binary.max_decoded_bytes;
  const home = folder({ "in/a.csv": content(100, 1), "in/b.csv": content(200, 2), "in/c.csv": content(300, 3), "in/d.csv": content(400, 4), "big/a.csv": content(50, 5), "big/z.csv": limit + 1 });
  const api = await corpusRuntime(t, service(calls, (path) => path === "in/b.csv"), { files_root: home });
  const stopping = await run(api, await planFor(api, { folder: "in" }));
  const stopped = await confirm(api, stopping);
  assert.notEqual(stopped.status, "completed");
  assert.deepEqual(calls.map((call) => call.path), ["in/a.csv", "in/b.csv"]);
  calls.length = 0;
  const over = await run(api, await planFor(api, { folder: "big" }));
  assert.deepEqual([over.status, over.error?.code], ["stopped", "compose_refused"], JSON.stringify(over.error));
  assert.match(over.error.message, /for big\/z\.csv: the composer answered file_too_large: .*file big\/z\.csv, bytes 5242880001, limit 5242880000.*\./u);
  assert.equal(calls.length, 0);
});

test("a plain multi-file stage offers approval to skip deterministic refusals", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, service(calls, (path) => path !== "in/d.csv"), {
    files_root: folder({ "in/a.csv": "a", "in/b.csv": "b", "in/c.csv": "c", "in/d.csv": "d" }),
  });
  const call = await publicTools(t, api);
  const made = await planFor(api, { folder: "in" });
  const plan = await call(planTool, planArgs(made));
  const passing = await call(runTool, runArgs(made, plan));
  assert.deepEqual(calls, []);
  assert.equal(typeof passing.confirmation.skip_failures, "string");
  assert.notEqual(passing.confirmation.skip_failures, passing.confirmation.digest);
  assert.equal(passing.confirmation.failure_question, undefined);
  const passed = await call(runTool, { run_id: passing.run_id, confirm: passing.confirmation.skip_failures });
  assert.deepEqual(calls.map((call) => call.path), ["in/a.csv", "in/b.csv", "in/c.csv", "in/d.csv"]);
  assert.deepEqual(passed.counts.records, { failed: 3, completed: 1 });
  assert.match(JSON.stringify(passed), /PathConflict/u);
});

const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value));
const planArgs = ({ goal, answers }) => ({ goal, answers });
const runArgs = (made, plan) => ({ ...planArgs(made)});
const planTool = "operation_plan";
const runTool = "operation_run";

test("a file run keeps the whole of what Microsoft said about a file it refused", async (t) => {
  const said = `The first line.\n${"x".repeat(20000)}\nThe last line.`;
  const api = await corpusRuntime(t, service([], (path) => path.endsWith("a.csv"), said), { files_root: folder({ "in/a.csv": "a", "in/b.csv": "b" }) });
  const waiting = await run(api, await planFor(api, { folder: "in" }));
  const done = await confirm(api, waiting);
  const { not_completed: [entry] } = await settledRun(api, { run_id: done.run_id, read: { not_completed: true } }, signal);
  assert.equal(entry.failures[0].error_message, said);
});

test("a long folder manifest of more than 200 files completes in one public run with paged review", async (t) => {
  const files = Object.fromEntries(Array.from({ length: 265 }, (_, index) => [
    `many/${"long-segment/".repeat(55)}${String(index).padStart(4, "0")}.csv`,
    content(12 + index % 5, index),
  ]));
  const expected = Object.keys(files).sort();
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: folder(files) });
  const call = await publicTools(t, api);
  const made = await planFor(api, { folder: "many" });
  const publicPlan = await call(planTool, planArgs(made));
  assert.equal(publicPlan.runnable, true);
  const waiting = await call(runTool, runArgs(made, publicPlan));
  const run_id = waiting.run_id;
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.error));
  assert.equal(waiting.confirmation.requests, expected.length);
  assert.equal(waiting.confirmation.set.count, expected.length);
  assert.deepEqual(calls, []);

  let offset = 0;
  const reviewed = [];
  do {
    const page = await call(runTool, { run_id, read: { confirmation: true, offset, limit: 100 } });
    assert.equal(page.total, expected.length);
    assert.equal(page.offset, offset);
    assert.ok(bytesOf(page.writes) <= runs.file_batch.manifest_page_bytes);
    assert.ok(page.writes.length > 0);
    reviewed.push(...page.writes);
    offset = page.next_offset;
  } while (offset !== null && offset !== undefined);
  assert.equal(reviewed.length, expected.length);
  assert.deepEqual(reviewed.map((write) => write.files[0]), expected.map((file) => ({ file, bytes: files[file].length, sha256: sha256(files[file]) })));
  assert.deepEqual(calls, []);

  const done = await call(runTool, { run_id, confirm: waiting.confirmation.digest });
  await assert.rejects(call(runTool, { run_id, confirm: waiting.confirmation.digest }), /confirm/i);
  assert.deepEqual([done.status, done.run_id, done.item_count, done.counts.records.completed], ["completed", run_id, expected.length, expected.length]);
  assert.deepEqual(calls.map(({ path, body }) => [path, sha256(body)]), expected.map((path) => [path, sha256(files[path])]));
});

test("both public answer forms send the selected bytes on independent Fabric and OneLake operations", async (t) => {
  const files = { "picked/a.csv": content(12, 3), "picked/b.csv": content(15, 4), "other/c.csv": content(18, 5) };
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: folder(files) });
  const call = await publicTools(t, api);
  for (const operation of [upload, "fabric/258"]) {
    for (const set of [{ folder: "picked" }, { files: ["other/c.csv", "picked/b.csv"] }]) {
      const preset = { [root]: { set } };
      const made = operation === upload ? await planFor(api, set) : await answered(api, [operation], { set: false, preset });
      const plan = await call(planTool, planArgs(made));
      assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
      const waiting = await call(runTool, runArgs(made, plan));
      assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.error));
      assert.deepEqual(calls, []);
      const expected = set.files ?? ["picked/a.csv", "picked/b.csv"];
      const page = await call(runTool, { run_id: waiting.run_id, read: { confirmation: true } });
      assert.deepEqual(page.writes.map((write) => write.files[0].file), expected);
      const done = await call(runTool, { run_id: waiting.run_id, confirm: waiting.confirmation.digest });
      assert.equal(done.status, "completed", JSON.stringify(done.error));
      const contract = contractOf(operation);
      const targetFor = (name) => {
        const answer = made.answers[`g1/path_parameters:${name}`];
        assert.ok(answer?.value ?? answer?.id, name);
        return answer.value ?? answer.id;
      };
      let destinations;
      if (operation === upload) {
        const base = new URL(page.writes[0].url).pathname.split("/").slice(0, 3).join("/");
        destinations = expected.map((file) => `${base}/${file}`);
      } else {
        const path = contract.path.replace(/\{([^}]+)\}/gu, (_, name) => targetFor(name));
        destinations = expected.map(() => path);
      }
      assert.deepEqual(calls.map((entry) => new URL(entry.target).host), expected.map(() => contract.host));
      assert.deepEqual(calls.map((entry) => decodeURIComponent(new URL(entry.target).pathname)), destinations);
      assert.deepEqual(calls.map((entry) => entry.target), page.writes.map((write) => write.url));
      assert.deepEqual(calls.map((entry) => sha256(entry.body)), expected.map((file) => sha256(files[file])));
      calls.length = 0;
    }
  }
});

test("public plan and run reject unsupported inputs and unavailable paths before writes", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: folder({ "picked/a.csv": "a", "picked/b.csv": "b" }) });
  const call = await publicTools(t, api);
  const baseline = await planFor(api, { folder: "picked" });
  const args = runArgs(baseline, await call(planTool, planArgs(baseline)));
  const edited = (set) => ({
    ...args, answers: { ...args.answers, [root]: { set } },
  });
  for (const set of [{ files: ["picked/a.csv", "picked/missing.csv"] }, { files: ["../outside.csv"] }, { folder: "../outside" }]) {
    const request = edited(set);
    const plan = await call(planTool, planArgs(request));
    const result = await call(runTool, runArgs(request, plan));
    assert.deepEqual([result.status, result.error?.code], ["stopped", "files_unavailable"]);
  }
  const goal = { operations: ["fabric/107"] };
  const ref = "g1/body:displayName";
  for (const set of [{ folder: "picked" }, { files: ["picked/a.csv"] }]) {
    const unsupported = { goal, answers: { [ref]: { set } } };
    await assert.rejects(call(planTool, unsupported), /answer/u);
    await assert.rejects(call(runTool, { ...unsupported}), /answer/u);
  }
  assert.deepEqual(calls, []);
});

const resume = (api, waiting, continued = signal) => settledRun(api, { run_id: waiting.run_id, continue: true }, continued);

test("the byte budget isolates an oversized-for-batch file in review and send, one batch after another in the same call, including uncertainty in a later batch", async (t) => {
  const big = runs.file_batch.work_bytes + 1;
  const chunk = Buffer.alloc(512 * 1024, 13);
  const visits = [];
  const writes = [];
  const fixture = folder({ "batch/a.csv": "a", "batch/b.csv": big, "batch/c.csv": "c" }, {
    async *chunks(location, _signal, value) {
      visits.push(location);
      if (typeof value === "number") {
        for (let remaining = value; remaining > 0; remaining -= chunk.length) yield chunk.subarray(0, Math.min(chunk.length, remaining));
      } else yield Buffer.from(value);
    },
  });
  const api = await corpusRuntime(t, async (url, init) => {
    if (init.method === "GET") return fakeService()(url, init);
    const path = new URL(url).pathname.split("/").slice(3).join("/");
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const buffer of init.body) { hash.update(buffer); bytes += buffer.length; }
    writes.push({ path, bytes, digest: hash.digest("hex") });
    if (path === "batch/c.csv") throw new Error("Connection closed after consuming the request");
    return uploadSuccess();
  }, { files_root: fixture });
  const made = await planFor(api, { folder: "batch" });
  const waiting = await run(api, made);
  assert.deepEqual([waiting.status, waiting.confirmation.requests, writeRows(waiting).length, visits.splice(0), writes.length], ["needs_confirmation", undefined, 3, ["batch/a.csv", "batch/b.csv", "batch/c.csv"], 0]);
  const reviewedBig = waiting.confirmation.files[1];
  const stopped = await confirm(api, waiting);
  assert.deepEqual([stopped.status, stopped.error?.code], ["stopped", "uncertain"]);
  assert.deepEqual(writes[1], { path: "batch/b.csv", bytes: big, digest: reviewedBig.sha256 });
  assert.deepEqual(writes.map((entry) => entry.path), ["batch/a.csv", "batch/b.csv", "batch/c.csv"]);
  await assert.rejects(resume(api, stopped), { code: "run_not_waiting" });
  await assert.rejects(confirm(api, waiting), { code: "confirmation_mismatch" });
  const retry = await run(api, await planFor(api, { files: ["batch/c.csv"] }));
  assert.deepEqual([retry.status, retry.error?.code, writes.length], ["stopped", "uncertain_earlier", 3]);
});

test("a day-old approval uploads both reviewed files in one public confirm call", async (t) => {
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const calls = [];
  const fixture = folder({ "batch/a.csv": "a", "batch/b.csv": "b" });
  const api = await corpusRuntime(t, service(calls), { files_root: fixture });
  const call = await publicTools(t, api);
  const made = await planFor(api, { folder: "batch" });
  const plan = await call(planTool, planArgs(made));
  const waiting = await call(runTool, runArgs(made, plan));
  assert.equal(waiting.confirmation.expires_in_ms, undefined);
  time += 86400000;
  assert.deepEqual(calls, []);
  const done = await call(runTool, { run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(calls.map((entry) => [entry.path, entry.body.toString()]), [["batch/a.csv", "a"], ["batch/b.csv", "b"]]);
});

test("discard and same-size edits during delayed file review protect the reviewed contents", async (t) => {
  let milliseconds = 1000;
  t.mock.method(Date, "now", () => milliseconds);
  const calls = [];
  const fixture = folder({ "batch/a.csv": "a", "batch/b.csv": "b" });
  const api = await corpusRuntime(t, service(calls), { files_root: fixture });
  const made = await planFor(api, { folder: "batch" });
  const first = await run(api, made);
  assert.equal(first.status, "needs_confirmation");
  const discarded = await settledRun(api, { run_id: first.run_id, discard: true }, signal);
  assert.deepEqual(discarded, { run_id: first.run_id, status: "stopped" });
  await assert.rejects(confirm(api, first), { code: "confirmation_mismatch" });
  const stale = await run(api, made);
  milliseconds += 86400000;
  fixture.data.set("batch/b.csv", "z");
  const renewed = await confirm(api, stale);
  assert.equal(renewed.status, "needs_confirmation");
  assert.ok(renewed.review_changed);
  assert.equal(calls.length, 0);
  await assert.rejects(confirm(api, stale), { code: "confirmation_mismatch" });
  assert.equal(renewed.run_id, stale.run_id);
  assert.notEqual(renewed.confirmation.digest, stale.confirmation.digest);
  fixture.data.set("batch/b.csv", "x");
  const result = await confirm(api, renewed);
  assert.deepEqual([result.status, result.error?.code], ["stopped", "compose_refused"]);
  assert.match(result.error.message, /onelake\/15, batch\/b\.csv\)$/u);
  assert.deepEqual(calls.map((entry) => [entry.path, entry.body.toString()]), [["batch/a.csv", "a"]]);
});

test("a call cancelled while a file set is hashed does not interrupt the run: each file is read once in review, once after approval and once to send it", async (t) => {
  let controller = new AbortController();
  const file = "batch/a.csv";
  const bytes = content(2 * blockBytes + 33, 1);
  const starts = [];
  const calls = [];
  const fixture = folder({ [file]: bytes }, {
    async *chunks(_location, _signal, value, start) {
      starts.push(start);
      controller.abort(new Error("Simulated caller cancellation"));
      yield value.subarray(start ?? 0);
    },
  });
  const api = await corpusRuntime(t, service(calls), { files_root: fixture });
  const made = await planFor(api, { folder: "batch" });
  const waiting = await settledRun(api, { goal: made.goal, answers: made.answers }, controller.signal);
  assert.deepEqual([waiting.status, starts, calls.length], ["needs_confirmation", [0], 0]);
  assert.equal(waiting.confirmation.files[0].sha256, sha256(bytes));
  controller = new AbortController();
  const done = await settledRun(api, { run_id: waiting.run_id, confirm: waiting.confirmation.digest }, controller.signal);
  assert.deepEqual([done.status, done.run_id, starts], ["completed", waiting.run_id, [0, 0, undefined]]);
  assert.deepEqual(calls.map(({ path, body }) => [path, sha256(body), body.length]), [[file, sha256(bytes), bytes.length]]);
});

test("a revision change while a file is checked again after approval blocks dispatch even if bytes are identical", async (t) => {
  const file = "batch/a.csv";
  const bytes = content(2 * blockBytes, 4);
  const calls = [];
  const starts = [];
  const fixture = folder({ [file]: bytes }, {
    async *chunks(_location, _signal, value, start) {
      starts.push(start);
      if (starts.length === 2) fixture.revisions.set(file, "updated");
      yield value.subarray(start ?? 0);
    },
  });
  const api = await corpusRuntime(t, service(calls), { files_root: fixture });
  const waiting = await run(api, await planFor(api, { folder: "batch" }));
  assert.equal(waiting.status, "needs_confirmation");
  const stopped = await confirm(api, waiting);
  assert.deepEqual([stopped.status, stopped.error?.code, starts, calls.length], ["stopped", "compose_refused", [0, 0], 0]);
  assert.match(stopped.error.message, /could not be composed for batch\/a\.csv: the composer answered file_changed\. A file changed after it was shown for review/u);
});

test("stream authentication withholds a same-size modified block and an uncertain attempt never replays", async (t) => {
  const file = "batch/a.csv";
  const approved = content(3 * blockBytes + 17, 7);
  for (const changedAt of [0, 2 * blockBytes + 5]) {
    await t.test(`change at byte ${changedAt}`, async (t) => {
      const replacement = Buffer.from(approved);
      replacement[changedAt] ^= 255;
      const observed = [];
      let attempts = 0;
      const fixture = folder({ [file]: approved }, {
        async *chunks(_location, _signal, value, start) {
          const body = start === undefined ? replacement : value;
          const stride = Math.floor(blockBytes / 3) + 1;
          for (let position = start ?? 0; position < body.length; position += stride) yield body.subarray(position, position + stride);
        },
      });
      const api = await corpusRuntime(t, async (url, init) => {
        if (init.method === "GET") return fakeService()(url, init);
        attempts += 1;
        for await (const bytes of init.body) observed.push(Buffer.from(bytes));
        return uploadSuccess();
      }, { files_root: fixture });
      const made = await planFor(api, { folder: "batch" });
      const waiting = await run(api, made);
      assert.equal(waiting.status, "needs_confirmation");
      const stopped = await confirm(api, waiting);
      assert.deepEqual([stopped.status, stopped.error?.code, attempts], ["stopped", "uncertain", 1]);
      const sent = Buffer.concat(observed);
      if (changedAt > 0) assert.ok(sent.length > 0);
      assert.ok(sent.length <= Math.floor(changedAt / blockBytes) * blockBytes, "the altered block must be withheld entirely");
      assert.deepEqual(sent, approved.subarray(0, sent.length), "only authenticated original bytes may reach fetch");
      await assert.rejects(resume(api, stopped), { code: "run_not_waiting" });
      await assert.rejects(confirm(api, waiting), { code: "confirmation_mismatch" });
      const retry = await run(api, made);
      assert.deepEqual([retry.status, retry.error?.code, attempts], ["stopped", "uncertain_earlier", 1]);
    });
  }
});

test("records_read uses the same paging budget as the selected file manifest", async (t) => {
  const files = Object.fromEntries(Array.from({ length: 110 }, (_, index) => [
    `many/${"long-segment/".repeat(65)}${String(index).padStart(4, "0")}.csv`,
    "x",
  ]));
  const api = await corpusRuntime(t, service([]), { files_root: folder(files) });
  const call = await publicTools(t, api);
  const made = await planFor(api, { folder: "many" });
  const waiting = await call(runTool, runArgs(made, await call(planTool, planArgs(made))));
  assert.equal(waiting.status, "needs_confirmation");

  const selected = await call(runTool, { run_id: waiting.run_id, read: { step: root, limit: 100 } });
  assert.ok(bytesOf(selected.records) <= runs.file_batch.manifest_page_bytes);
  assert.equal(selected.next_offset, selected.records.length);
  let offset = 0;
  const received = [];
  do {
    const page = await call(runTool, { run_id: waiting.run_id, read: { step: root, offset, limit: 100, records_read: true } });
    assert.deepEqual([page.records_read, page.total, page.offset], [true, Object.keys(files).length, offset]);
    assert.ok(bytesOf(page.records) <= runs.file_batch.manifest_page_bytes, `${bytesOf(page.records)} bytes`);
    assert.ok(page.records.length > 0);
    received.push(...page.records);
    offset = page.next_offset;
    if (offset != null) assert.equal(offset, received.length);
  } while (offset !== null && offset !== undefined);
  assert.deepEqual(received.map((entry) => entry.path), Object.keys(files));
});

test("the public single-file answer still streams a single confirmed request", async (t) => {
  const file = "picked/a.csv";
  const body = content(37, 5);
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: folder({ [file]: body, "picked/b.csv": "other" }) });
  const call = await publicTools(t, api);
  const made = await answered(api, [upload], {
    set: false,
    preset: {
      [root]: { file },
      "g1/path_parameters:itemRelativePath": { value: file },
    },
  });
  const plan = await call(planTool, planArgs(made));
  assert.equal(plan.runnable, true);
  const waiting = await call(runTool, runArgs(made, plan));
  assert.equal(waiting.status, "needs_confirmation");
  assert.equal(waiting.file_set, undefined);
  assert.deepEqual(calls, []);
  const done = await call(runTool, { run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(calls.map((entry) => [entry.path, entry.streamed, entry.body]), [[file, true, body]]);
});

test("large previews retain the target and hashes and preserve the reviewed headers", async (t) => {
  const file = "picked/a.csv";
  const content = "a";
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: folder({ [file]: content }) });
  const call = await publicTools(t, api);
  const headers = ["x-ms-blob-content-type", "x-ms-blob-content-language", "x-ms-blob-cache-control"];
  const value = "x".repeat(Math.ceil(runs.file_batch.review_preview_bytes / headers.length));
  const extra = Object.fromEntries(headers.map((name) => [
    `g1/header_parameters:${name}`,
    { value },
  ]));
  const made = await planFor(api, { folder: "picked" }, extra);
  const waiting = await call(runTool, runArgs(made, await call(planTool, planArgs(made))));
  assert.equal(waiting.status, "needs_confirmation");
  const page = await call(runTool, { run_id: waiting.run_id, read: { confirmation: true } });
  const [request] = page.writes;
  assert.equal(request.preview_omitted, true);
  assert.equal(request.headers, undefined);
  assert.match(request.request_sha256, /^[a-f0-9]{64}$/u);
  assert.deepEqual(request.files, [{ file, bytes: 1, sha256: sha256(content) }]);
  assert.deepEqual(calls, []);
  const done = await call(runTool, { run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(calls[0].target, request.url);
  assert.deepEqual(headers.map((name) => calls[0].headers.get(name)), headers.map(() => value));
});

test("the public Fabric dataflow upgrade packs a large record set at its actual contract limit", async (t) => {
  const operation = "fabric/822";
  const contract = contractOf(operation);
  const limit = contract.body.members.find((member) => member.name === "dataflows").max_items;
  assert.equal(limit, 50);
  const workspace = guid(1);
  const records = Array.from({ length: 263 }, (_, index) => ({
    objectId: guid(index + 1000), name: `Dataflow ${index} ${"long ".repeat(110)}`,
  }));
  const names = [];
  const writes = [];
  const json = (body) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const api = await corpusRuntime(t, async (url, init) => {
    const target = new URL(url);
    const route = `${init.method} ${target.host}${target.pathname}`;
    if (route === "GET api.fabric.microsoft.com/v1/workspaces") {
      names.push(route);
      return json({ value: [{ id: workspace, displayName: "Migration", type: "Workspace" }] });
    }
    if (route === `GET api.powerbi.com/v1.0/myorg/groups/${workspace}/dataflows`) {
      names.push(route);
      return json({ value: records });
    }
    assert.equal(route, `POST ${contract.host}${contract.path.replace("{workspaceId}", workspace)}`);
    const body = JSON.parse(await new Response(init.body).text());
    writes.push({ url: target.href, body });
    return json({ summary: { totalCount: body.dataflows.length, succeededCount: body.dataflows.length, failedCount: 0 }, migrations: [] });
  }, { files_root: folder({}) });
  const call = await publicTools(t, api);
  const ref = "g1/body:dataflows[].id";
  const made = {
    goal: { operations: [operation] },
    answers: {
      "g1/path_parameters:workspaceId": { match: { displayName: "Migration" } },
      [ref]: { set: "all" },
    },
  };
  const plan = await call(planTool, planArgs(made));
  assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
  const first = await call(runTool, runArgs(made, plan));
  const run_id = first.run_id;
  assert.deepEqual(writes, []);
  const waiting = first;
  assert.deepEqual([waiting.run_id, waiting.status, waiting.confirmation?.set.count], [run_id, "needs_confirmation", records.length], JSON.stringify(waiting.error));
  assert.equal(names.length, 2);
  const requests = Math.ceil(records.length / limit);
  assert.equal(waiting.confirmation.requests ?? writeRows(waiting).length, requests);

  async function pages(selector, key, total) {
    const rows = [];
    let offset = 0;
    do {
      const page = await call(runTool, { run_id, read: { [selector]: true, offset, limit: 100 } });
      assert.deepEqual([page.run_id, page.offset, page.total], [run_id, offset, total]);
      assert.ok(page[key].length > 0);
      assert.ok(bytesOf(page[key]) <= runs.record_batch.manifest_page_bytes);
      rows.push(...page[key]);
      offset = page.next_offset;
      if (offset != null) assert.equal(offset, rows.length);
    } while (offset != null);
    assert.equal(rows.length, total);
    return rows;
  }

  const reviewed = await pages("confirmation", "writes", requests);
  const expected = Array.from({ length: requests }, (_, index) => ({
    url: `https://${contract.host}${contract.path.replace("{workspaceId}", workspace)}`,
    body: { dataflows: records.slice(index * limit, (index + 1) * limit).map(({ objectId }) => ({ id: objectId })) },
  }));
  assert.deepEqual(reviewed.map(({ request_item, record_count }) => [request_item, record_count]), expected.map(({ body }, index) => [index, body.dataflows.length]));
  assert.deepEqual(reviewed.map(({ url, body }) => ({ url, body })), expected);
  const targets = await pages("targets", "targets", records.length);
  assert.deepEqual(targets.map(({ id, request_item }) => [id, request_item]), records.map(({ objectId }, index) => [objectId, Math.floor(index / limit)]));
  assert.deepEqual(writes, []);

  const done = await call(runTool, { run_id, confirm: waiting.confirmation.digest });
  assert.deepEqual([done.run_id, done.status], [run_id, "completed"], JSON.stringify(done.error));
  assert.deepEqual(writes, expected);
});

test("independent file selections in successive goals upload only their own files", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: folder({ "a.csv": "first", "b.csv": "second" }) });
  const preset = {};
  for (const [goal, file] of [["g1", "a.csv"], ["g2", "b.csv"]]) {
    const body = goal + "/body:$root";
    preset[body] = { set: { files: [file] } };
    preset[goal + "/path_parameters:itemRelativePath"] = { from_record: { set: body, member: "path" } };
  }
  const made = await answered(api, [upload, upload], { set: false, preset });
  assert.equal(made.plan.runnable, true, JSON.stringify(made.plan.questions));
  let view = await run(api, made);
  assert.deepEqual(calls, []);
  while (view.status === "needs_confirmation") view = await confirm(api, view);
  assert.equal(view.status, "completed", JSON.stringify(view.error));
  assert.deepEqual(calls.map(({ path, body }) => [path, body.toString()]), [["a.csv", "first"], ["b.csv", "second"]]);
});

test("a file set's confirmation lists a looked-up path stated as a value as unchecked, as the plan does, and a path taken from each file's record is not listed", async (t) => {
  const api = await corpusRuntime(t, service([]), { files_root: folder({ "Files/crm/a.csv": "a", "Files/crm/b.csv": "b" }) });
  const pathRef = "g1/path_parameters:itemRelativePath";
  const plan = (path) => answered(api, ["onelake/21"], { set: false, preset: { [root]: { set: { folder: "Files/crm" } }, [pathRef]: path } });
  const fromRecord = await plan({ from_record: { set: root, member: "path" } });
  assert.equal(fromRecord.plan.runnable, true, JSON.stringify(fromRecord.plan.questions));
  assert.equal((await operationHandlers.operation_plan(api, { goal: fromRecord.goal, answers: fromRecord.answers })).unchecked, undefined);
  assert.equal((await run(api, fromRecord)).confirmation.unchecked, undefined);
  const stated = await plan({ value: "Files/crm/a.csv" });
  assert.equal(stated.plan.runnable, true, JSON.stringify(stated.plan.questions));
  const reply = await operationHandlers.operation_plan(api, { goal: stated.goal, answers: stated.answers });
  assert.deepEqual(tableRows(reply.unchecked).map((entry) => [entry.ref, entry.value, entry.lists.map((list) => list.split(" ")[0])]), [[pathRef, "Files/crm/a.csv", ["onelake/72"]]]);
  const waiting = await run(api, stated);
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.error));
  assert.equal(typeof waiting.confirmation.set.bytes, "number");
  assert.deepEqual(waiting.confirmation.unchecked, reply.unchecked);
});
