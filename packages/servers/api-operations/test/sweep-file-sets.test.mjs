import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createGateway } from "@spotultra/gateway-core";

const fixtureFiles = new Map();
mock.module(new URL("../dist/src/storage/downloads.js", import.meta.url), {
  exports: { createDownloadWriter: () => {
    const contents = new Map();
    return {
      async write(request) {
        const body = Buffer.from(await new Response(request.body).arrayBuffer());
        const path = String(contents.size);
        contents.set(path, body);
        return { path, filename: path, bytes: body.length, sha256: sha256(body), media_type: request.media_type };
      },
      read: async (file) => contents.get(file.path),
    };
  } },
});
mock.module(new URL("../dist/src/storage/local.js", import.meta.url), {
  exports: { createFileReader: (root) => fixtureFiles.get(root) },
});

const { createApiOperationsRuntime, createApiOperationsServer } = await import("../dist/src/index.js");
const { operationHandlers } = await import("../dist/src/server/operations.js");
const { context, corpusRoot, signal } = await import("./support/corpus.mjs");
const { answered } = await import("./support/driver.mjs");
const { contractOf, guid, liveOperations } = await import("./support/generate.mjs");
const { fakeService } = await import("./support/service.mjs");

const runs = JSON.parse(readFileSync(new URL("../config/runs/limits.json", import.meta.url), "utf8"));
const { authentication_block_bytes: blockBytes } = JSON.parse(readFileSync(new URL("../config/execution/files.json", import.meta.url), "utf8"));
const settings = JSON.parse(readFileSync(new URL("../config/execution/settings.json", import.meta.url), "utf8"));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const content = (size, seed) => Buffer.from(Uint8Array.from({ length: size }, (_, index) => (index * 31 + seed) % 251));
const root = "g1/body:$root";
const upload = "onelake/15";

function folder(t, files, options = {}) {
  const key = t.name;
  const data = new Map(Object.entries(files));
  const revisions = new Map();
  const find = async (path) => {
    if (!data.has(path)) throw new Error("File missing or outside fixture");
    const value = data.get(path);
    return { path, location: path, bytes: typeof value === "number" ? value : Buffer.byteLength(value), revision: revisions.get(path) ?? "original" };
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
  fixtureFiles.set(key, reader);
  t.after(() => fixtureFiles.delete(key));
  return { key, data, revisions };
}

async function corpusRuntime(t, fetch, { files_root }) {
  const api = await createApiOperationsRuntime({
    corpus_root: corpusRoot,
    downloads_root: files_root.key,
    files_root: files_root.key,
    invocation: async () => context,
    credentials: { acquire: async () => "test-token" },
    fetch,
  });
  t.after(() => api.close());
  return api;
}

const runtime = JSON.parse(readFileSync(new URL("../../../spotultra-mcp/config/runtime.json", import.meta.url), "utf8"));

async function publicTools(t, api) {
  const server = createApiOperationsServer(api);
  const client = new Client({ name: "file-set-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const normalize = (value) => JSON.parse(JSON.stringify(value));
  const metadata = runtime.authored_servers["api-operations"];
  const gateway = createGateway({
    definitions: [{ ...metadata, source: "shipped", kind: "spotultra", endpoint: "http://127.0.0.1:1/mcp", resource: null, context: [] }],
    limits: runtime.gateway_limits,
    upstream: {
      listTools: async () => normalize((await client.listTools()).tools),
      callTool: async (_target, name, input, signal, toolDefinition) => normalize(await client.callTool({ name, arguments: input }, { signal, toolDefinition })),
      async close() {},
    },
  });
  t.after(async () => { await Promise.allSettled([client.close(), server.close()]); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return async (name, args) => {
    const identity = { server_id: metadata.id, tool: name };
    const described = await gateway.execute({ mode: "describe", ...identity });
    const called = await gateway.execute({ mode: "call", ...identity, schema_sha256: described.schema_sha256, arguments: args });
    const result = called.result;
    const payload = JSON.parse(result.content[0].text);
    if (result.isError) throw Object.assign(new Error(result.content[0].text), { code: payload.error?.code ?? payload.code });
    return payload;
  };
}

function uploadSuccess() {
  const variant = contractOf(upload).response.variants[0];
  return new Response(null, { status: variant.status, headers: Object.fromEntries((variant.headers?.members ?? []).filter((member) => member.always_present === true).map((member) => [member.name, "AAAAAAAAAAA="])) });
}

function service(calls, refuse = () => false) {
  return async (url, init) => {
    if (init.method === "GET") return fakeService()(url, init);
    const target = new URL(url);
    const path = decodeURIComponent(target.pathname).split("/").slice(3).join("/");
    const body = Buffer.from(await new Response(init.body).arrayBuffer());
    calls.push({ path, body, target: target.href, headers: new Headers(init.headers), streamed: init.body instanceof ReadableStream });
    if (target.host === contractOf("fabric/258").host) return fakeService()(url, init);
    if (refuse(path)) return new Response(JSON.stringify({ error: { code: "PathConflict", message: "The specified path exists." } }), { status: 409, headers: { "content-type": "application/json" } });
    return uploadSuccess();
  };
}

function planFor(api, said, set, extra = {}) {
  return answered(api, [upload], { set: false, preset: { [root]: { from: "person", said, set }, "g1/path_parameters:itemRelativePath": { from: "person", said, from_record: { set: root, member: "path" } }, ...extra } });
}

const run = (api, made) => operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
const confirm = (api, waiting, digest = waiting.confirmation.digest) => operationHandlers.operation_run(api, { run_id: waiting.run_id, confirm: digest }, signal);

test("every input of a goal operation that takes a file's bytes as the whole body offers a set of files, and the other inputs of the operation then take a value of each file", async (t) => {
  const api = await corpusRuntime(t, service([]), { files_root: await folder(t, { "a.csv": "a" }) });
  let offered = 0;
  let taking = 0;
  for (const id of liveOperations) {
    const body = contractOf(id).body;
    if (body?.root?.format !== "binary" || body.inline_multipart_file !== undefined) continue;
    const bare = await operationHandlers.operation_plan(api, { goal: { operations: [id], need: { said: "generated" } }, answers: {} });
    const question = bare.questions.find((entry) => entry.ref === root);
    if (question === undefined) continue;
    assert.equal(typeof question.answer_forms.set_of_files, "string", id);
    const set = await operationHandlers.operation_plan(api, { goal: { operations: [id], need: { said: "generated" } }, answers: { [root]: { from: "person", said: "send every file in the folder data", set: { folder: "data" } } } });
    const other = set.questions.find((entry) => entry.answer_forms.from_record !== undefined);
    if (other !== undefined) { assert.deepEqual(other.answer_forms.from_record, { set: root, members: ["path", "name", "folder", "bytes"] }, id); taking += 1; }
    offered += 1;
  }
  assert.ok(offered >= 8 && taking >= 5, `${offered} offered, ${taking} with another input that takes a value of each file`);
});

test("a folder of files is sent in one run, one request for each file: the confirmation lists every file by path, size and SHA-256 before anything is sent, and each file's bytes go to the place taken from its own path", async (t) => {
  const files = {};
  for (let index = 0; index < 70; index += 1) files[`Files/crm/${index % 7 === 0 ? "archive/" : ""}table-${String(index).padStart(2, "0")}.csv`] = content(index === 3 ? 0 : index === 5 ? settings.limits.requests.max_body_bytes + 5 : 900 + index, index);
  files["Files/other/left.csv"] = content(10, 1);
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: await folder(t, files) });
  const made = await planFor(api, "upload every file in the folder Files/crm to the same path in the lakehouse", { folder: "Files/crm" });
  assert.equal(made.refusal, undefined, made.refusal?.message);
  assert.ok(made.plan.runnable, JSON.stringify(made.plan.questions));
  const waiting = await run(api, made);
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.stop));
  assert.equal(calls.length, 0);
  const expected = Object.keys(files).filter((path) => path.startsWith("Files/crm/")).sort();
  assert.equal(expected.length, 70);
  const [write] = waiting.confirmation.writes;
  assert.equal(write.requests, 70);
  assert.deepEqual(write.files, expected.map((path) => ({ file: path, bytes: files[path].length, sha256: sha256(files[path]) })));
  const done = await confirm(api, waiting);
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.deepEqual(calls.map((call) => [call.path, call.streamed, sha256(call.body)]), expected.map((path) => [path, true, sha256(files[path])]));
});

test("files named one by one are a set too; a file the person did not name is refused, a file that is not there stops the run before anything is sent, and so does a folder without files", async (t) => {
  const calls = [];
  const home = await folder(t, { "one.csv": content(100, 1), "two.csv": content(200, 2), "three.csv": content(300, 3) });
  const api = await corpusRuntime(t, service(calls), { files_root: home });
  const named = await planFor(api, "upload one.csv and three.csv under their own names", { files: ["one.csv", "three.csv"] });
  const waiting = await run(api, named);
  assert.deepEqual(waiting.confirmation?.writes[0].files.map((entry) => entry.file), ["one.csv", "three.csv"], JSON.stringify(waiting.stop));
  assert.equal((await confirm(api, waiting)).status, "completed");
  assert.deepEqual(calls.map((call) => call.path), ["one.csv", "three.csv"]);
  calls.length = 0;
  await assert.rejects(planFor(api, "upload one.csv under its own name", { files: ["one.csv", "two.csv"] }), { code: "answer_not_stated" });
  const absent = await run(api, await planFor(api, "upload one.csv and four.csv under their own names", { files: ["one.csv", "four.csv"] }));
  assert.deepEqual([absent.status, absent.stop?.reason], ["stopped", "files_unavailable"], JSON.stringify(absent.stop));
  const outside = await run(api, await planFor(api, "upload every file in the folder ../elsewhere", { folder: "../elsewhere" }));
  assert.deepEqual([outside.status, outside.stop?.reason], ["stopped", "files_unavailable"], JSON.stringify(outside.stop));
  const none = await run(api, await planFor(api, "upload every file in the folder empty", { folder: "empty" }));
  assert.deepEqual([none.status, none.stop?.reason], ["stopped", "empty_set"], JSON.stringify(none.stop));
  assert.equal(calls.length, 0);
});

test("a deterministic service refusal stops the send and the operation size limit stops the entire review", async (t) => {
  const calls = [];
  const policy = JSON.parse(readFileSync(new URL("../config/wire-policies.json", import.meta.url), "utf8")).operations[upload];
  const home = await folder(t, { "in/a.csv": content(100, 1), "in/b.csv": content(200, 2), "in/c.csv": content(300, 3), "in/d.csv": content(400, 4), "big/a.csv": content(50, 5), "big/z.csv": policy.binary_max_bytes + 1 });
  const api = await corpusRuntime(t, service(calls, (path) => path === "in/b.csv"), { files_root: home });
  const said = "upload every file in the folder in under its own path";
  const stopping = await run(api, await planFor(api, said, { folder: "in" }));
  const stopped = await confirm(api, stopping);
  assert.notEqual(stopped.status, "completed");
  assert.deepEqual(calls.map((call) => call.path), ["in/a.csv", "in/b.csv"]);
  calls.length = 0;
  const reviewing = await run(api, await planFor(api, "upload every file in the folder big under its own path", { folder: "big" }));
  assert.equal(reviewing.status, "paused");
  assert.equal(calls.length, 0);
  const over = await resume(api, reviewing);
  assert.deepEqual([over.status, over.stop?.reason, over.stop?.facts?.error?.code, over.stop?.facts?.error?.file], ["stopped", "compose_refused", "file_too_large", "big/z.csv"], JSON.stringify(over.stop));
  assert.equal(calls.length, 0);
});

test("a plain multi-file stage offers approval to skip deterministic refusals", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, service(calls, (path) => path === "in/b.csv"), {
    files_root: folder(t, { "in/a.csv": "a", "in/b.csv": "b", "in/c.csv": "c", "in/d.csv": "d" }),
  });
  const said = "upload every file in the folder in under its own path";
  const passing = await run(api, await planFor(api, said + ", and carry on past files that fail", { folder: "in" }));
  assert.equal(typeof passing.confirmation.skip_failures?.digest, "string");
  const passed = await confirm(api, passing, passing.confirmation.skip_failures.digest);
  assert.deepEqual(calls.map((call) => call.path), ["in/a.csv", "in/b.csv", "in/c.csv", "in/d.csv"]);
  assert.match(JSON.stringify(passed), /in\/b\.csv/u);
  assert.match(JSON.stringify(passed), /PathConflict/u);
});

const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value));
const planArgs = ({ goal, answers }) => ({ goal, answers });
const runArgs = (made, plan) => ({ ...planArgs(made), plan_sha256: plan.plan_sha256 });
const planTool = "operation_plan";
const runTool = "operation_run";

test("a long folder manifest of more than 200 files completes in one public run with paged review", async (t) => {
  const files = Object.fromEntries(Array.from({ length: 265 }, (_, index) => [
    `many/${"long-segment/".repeat(55)}${String(index).padStart(4, "0")}.csv`,
    content(12 + index % 5, index),
  ]));
  const expected = Object.keys(files).sort();
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: folder(t, files) });
  const call = await publicTools(t, api);
  const made = await planFor(api, "upload every file in the folder many under its own path", { folder: "many" });
  const publicPlan = await call(planTool, planArgs(made));
  assert.equal(publicPlan.runnable, true);
  const initial = await call(runTool, runArgs(made, publicPlan));
  const run_id = initial.run_id;
  assert.equal(initial.status, "paused");
  assert.equal(initial.file_set.phase, "review");
  assert.ok(initial.file_set.files_in_phase > 0 && initial.file_set.files_in_phase < expected.length);
  assert.equal(initial.confirmation, undefined);
  const read = await call(planTool, { goal: { operations: ["fabric/106"], need: { said: "list the workspaces" } }, answers: {} });
  const readDone = await call(runTool, { plan_sha256: read.plan_sha256, goal: { operations: ["fabric/106"], need: { said: "list the workspaces" } }, answers: {} });
  assert.equal(readDone.status, "completed");
  const waiting = await call(runTool, { run_id, continue: true });
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.stop));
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

  const sent = await call(runTool, { run_id, confirm: waiting.confirmation.digest });
  assert.equal(sent.status, "paused");
  assert.equal(sent.file_set.phase, "send");
  assert.equal(sent.file_set.approved_requests_remaining, expected.length - calls.length);
  assert.ok(calls.length > 0 && calls.length < expected.length);
  await assert.rejects(call(runTool, { run_id, confirm: waiting.confirmation.digest }), /confirm/i);
  const done = await call(runTool, { run_id, continue: true });
  assert.deepEqual([done.status, done.run_id, done.item_count, done.counts.records.completed], ["completed", run_id, expected.length, expected.length]);
  assert.deepEqual(calls.map(({ path, body }) => [path, sha256(body)]), expected.map((path) => [path, sha256(files[path])]));
});

test("both public answer forms send the selected bytes on independent Fabric and OneLake operations", async (t) => {
  const files = { "picked/a.csv": content(12, 3), "picked/b.csv": content(15, 4), "other/c.csv": content(18, 5) };
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: folder(t, files) });
  const call = await publicTools(t, api);
  for (const operation of [upload, "fabric/258"]) {
    for (const set of [{ folder: "picked" }, { files: ["other/c.csv", "picked/b.csv"] }]) {
      const said = "upload the folder picked or the named files picked/b.csv and other/c.csv";
      const preset = { [root]: { from: "person", said, set } };
      const made = operation === upload ? await planFor(api, said, set) : await answered(api, [operation], { set: false, preset });
      const plan = await call(planTool, planArgs(made));
      assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
      const waiting = await call(runTool, runArgs(made, plan));
      assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.stop));
      assert.deepEqual(calls, []);
      const expected = set.files ?? ["picked/a.csv", "picked/b.csv"];
      const page = await call(runTool, { run_id: waiting.run_id, read: { confirmation: true } });
      assert.deepEqual(page.writes.map((write) => write.files[0].file), expected);
      const done = await call(runTool, { run_id: waiting.run_id, confirm: waiting.confirmation.digest });
      assert.equal(done.status, "completed", JSON.stringify(done.stop));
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

test("public plan and run reject malformed sets, unsupported inputs, provenance and unavailable paths before writes", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: folder(t, { "picked/a.csv": "a", "picked/b.csv": "b" }) });
  const call = await publicTools(t, api);
  const baseline = await planFor(api, "upload every file in the folder picked", { folder: "picked" });
  const args = runArgs(baseline, await call(planTool, planArgs(baseline)));
  const edited = (set, said = "upload the folder picked and the file picked/a.csv") => ({
    ...args, answers: { ...args.answers, [root]: { from: "person", said, set } },
  });
  for (const set of [{ folder: "picked", files: ["picked/a.csv"] }, {}, { files: [] }, { files: [7] }, { folder: "" }, { folder: "picked", extra: true }]) {
    for (const [tool, request] of [[planTool, planArgs(edited(set))], [runTool, edited(set)]]) {
      await assert.rejects(call(tool, request), { code: "arguments_invalid" }, JSON.stringify([tool, set]));
    }
  }
  const unstated = edited({ files: ["picked/a.csv", "picked/b.csv"] }, "upload only picked/a.csv");
  await assert.rejects(call(planTool, planArgs(unstated)), /answer_not_stated/u);
  await assert.rejects(call(runTool, unstated), /answer_not_stated/u);
  for (const set of [{ files: ["picked/a.csv", "picked/missing.csv"] }, { files: ["../outside.csv"] }, { folder: "../outside" }]) {
    const request = edited(set, "upload picked/a.csv, picked/missing.csv, ../outside.csv and the folder ../outside");
    const plan = await call(planTool, planArgs(request));
    const result = await call(runTool, runArgs(request, plan));
    assert.deepEqual([result.status, result.stop?.reason], ["stopped", "files_unavailable"]);
  }
  const goal = { operations: ["fabric/107"], need: { said: "create a workspace" } };
  const ref = "g1/body:displayName";
  for (const set of [{ folder: "picked" }, { files: ["picked/a.csv"] }]) {
    const unsupported = { goal, answers: { [ref]: { from: "person", said: "use the folder picked and picked/a.csv", set } } };
    await assert.rejects(call(planTool, unsupported), /answer/u);
    await assert.rejects(call(runTool, { ...unsupported, plan_sha256: args.plan_sha256 }), /answer/u);
  }
  assert.deepEqual(calls, []);
});

const resume = (api, waiting, continued = signal) => operationHandlers.operation_run(api, { run_id: waiting.run_id, continue: true }, continued);

test("the byte budget isolates an oversized-for-batch file in review and send, including uncertainty after a batch boundary", async (t) => {
  const big = runs.file_batch.work_bytes + 1;
  const chunk = Buffer.alloc(512 * 1024, 13);
  const visits = [];
  const writes = [];
  const fixture = folder(t, { "batch/a.csv": "a", "batch/b.csv": big, "batch/c.csv": "c" }, {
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
  const made = await planFor(api, "upload the folder batch", { folder: "batch" });
  const first = await run(api, made);
  assert.deepEqual([first.status, first.file_set.files_in_phase, visits.splice(0), writes.length], ["paused", 1, ["batch/a.csv"], 0]);
  const second = await resume(api, first);
  assert.deepEqual([second.status, second.file_set.files_in_phase, visits.splice(0), writes.length], ["paused", 2, ["batch/b.csv"], 0]);
  const waiting = await resume(api, second);
  assert.deepEqual([waiting.status, waiting.confirmation.requests, visits.splice(0), writes.length], ["needs_confirmation", 3, ["batch/c.csv"], 0]);
  const reviewedBig = waiting.confirmation.writes[0].files[1];
  const sentA = await confirm(api, waiting);
  assert.deepEqual([sentA.status, sentA.file_set.files_in_phase, visits.splice(0)], ["paused", 1, ["batch/a.csv", "batch/a.csv"]], JSON.stringify({ stop: sentA.stop, writes }));
  const sentB = await resume(api, sentA);
  assert.deepEqual([sentB.status, sentB.file_set.files_in_phase, visits.splice(0)], ["paused", 2, ["batch/b.csv", "batch/b.csv"]]);
  assert.deepEqual(writes[1], { path: "batch/b.csv", bytes: big, digest: reviewedBig.sha256 });
  const stopped = await resume(api, sentB);
  assert.deepEqual([stopped.status, stopped.stop?.reason], ["stopped", "uncertain"]);
  assert.deepEqual(writes.map((entry) => entry.path), ["batch/a.csv", "batch/b.csv", "batch/c.csv"]);
  await assert.rejects(resume(api, stopped), { code: "run_not_waiting" });
  await assert.rejects(confirm(api, waiting), { code: "confirmation_mismatch" });
  const retry = await run(api, await planFor(api, "upload batch/c.csv", { files: ["batch/c.csv"] }));
  assert.deepEqual([retry.status, retry.stop?.reason, writes.length], ["stopped", "uncertain_earlier", 3]);
});

test("discard, expiry and a same-size edit after approval never dispatch a changed file", async (t) => {
  let milliseconds = 1000;
  t.mock.method(Date, "now", () => milliseconds);
  const calls = [];
  const fixture = folder(t, { "batch/a.csv": "a", "batch/b.csv": "b" });
  const api = await corpusRuntime(t, service(calls), { files_root: fixture });
  const made = await planFor(api, "upload the folder batch", { folder: "batch" });
  const first = await run(api, made);
  assert.equal(first.status, "needs_confirmation");
  const discarded = await operationHandlers.operation_run(api, { run_id: first.run_id, discard: true }, signal);
  assert.deepEqual([discarded.status, discarded.stop.reason, discarded.released], ["stopped", "discarded", 2]);
  await assert.rejects(confirm(api, first), { code: "confirmation_mismatch" });
  const stale = await run(api, made);
  milliseconds += runs.confirmation_ttl_ms + 1;
  await assert.rejects(confirm(api, stale), { code: "confirmation_mismatch" });
  const renewed = await resume(api, stale);
  assert.equal(renewed.run_id, stale.run_id);
  assert.notEqual(renewed.confirmation.digest, stale.confirmation.digest);
  fixture.data.set("batch/b.csv", "x");
  const result = await confirm(api, renewed);
  assert.deepEqual([result.status, result.stop?.reason, result.stop?.facts?.error?.code], ["stopped", "compose_refused", "file_changed"]);
  assert.deepEqual(calls.map((entry) => [entry.path, entry.body.toString()]), [["batch/a.csv", "a"]]);
});

test("review and post-approval revalidation resume hashing from their saved offset", async (t) => {
  let now = 1000;
  let controller;
  let interrupt = "budget";
  t.mock.method(Date, "now", () => now);
  const file = "batch/a.csv";
  const bytes = content(2 * blockBytes + 33, 1);
  const resumedAt = blockBytes + 16;
  const starts = [];
  const calls = [];
  const fixture = folder(t, { [file]: bytes }, {
    async *chunks(_location, _signal, value, start) {
      starts.push(start);
      if (start === 0) {
        yield value.subarray(0, blockBytes - 7);
        yield value.subarray(blockBytes - 7, resumedAt);
        if (interrupt === "budget") now += runs.call_budget_ms + 1;
        else controller.abort(new Error("Simulated caller cancellation"));
      }
      yield value.subarray(start === 0 ? resumedAt : start ?? 0);
    },
  });
  const api = await corpusRuntime(t, service(calls), { files_root: fixture });
  const made = await planFor(api, "upload the folder batch", { folder: "batch" });
  const first = await run(api, made);
  assert.deepEqual([first.status, first.file_set.phase, first.file_set.files_in_phase, starts, calls.length], ["paused", "review", 0, [0], 0]);
  const waiting = await resume(api, first);
  assert.deepEqual([waiting.status, waiting.run_id, starts, calls.length], ["needs_confirmation", first.run_id, [0, resumedAt], 0]);
  assert.equal(waiting.confirmation.writes[0].files[0].sha256, sha256(bytes));

  interrupt = "cancel";
  controller = new AbortController();
  const approved = await operationHandlers.operation_run(api, { run_id: first.run_id, confirm: waiting.confirmation.digest }, controller.signal);
  assert.deepEqual([approved.status, approved.file_set.phase, approved.file_set.approved_requests_remaining, starts, calls.length], ["paused", "send", 1, [0, resumedAt, 0], 0]);
  const done = await resume(api, approved);
  assert.deepEqual([done.status, done.run_id, starts], ["completed", first.run_id, [0, resumedAt, 0, resumedAt, undefined]]);
  assert.deepEqual(calls.map(({ path, body }) => [path, sha256(body), body.length]), [[file, sha256(bytes), bytes.length]]);
});

test("a revision change between interrupted revalidation calls blocks dispatch even if bytes are identical", async (t) => {
  const file = "batch/a.csv";
  const bytes = content(2 * blockBytes, 4);
  const calls = [];
  const starts = [];
  const controller = new AbortController();
  let interrupt = false;
  const fixture = folder(t, { [file]: bytes }, {
    async *chunks(_location, _signal, value, start) {
      starts.push(start);
      if (interrupt) {
        yield value.subarray(start, blockBytes);
        controller.abort(new Error("Simulated caller cancellation"));
        return;
      }
      yield value.subarray(start ?? 0);
    },
  });
  const api = await corpusRuntime(t, service(calls), { files_root: fixture });
  const waiting = await run(api, await planFor(api, "upload the folder batch", { folder: "batch" }));
  assert.equal(waiting.status, "needs_confirmation");
  interrupt = true;
  const approved = await operationHandlers.operation_run(api, { run_id: waiting.run_id, confirm: waiting.confirmation.digest }, controller.signal);
  assert.deepEqual([approved.status, approved.file_set.phase, starts, calls.length], ["paused", "send", [0, 0], 0]);
  fixture.revisions.set(file, "updated");
  interrupt = false;
  const stopped = await resume(api, approved);
  assert.deepEqual([stopped.status, stopped.stop?.reason, stopped.stop?.facts?.error?.code, starts, calls.length], ["stopped", "compose_refused", "file_changed", [0, 0], 0]);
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
      const fixture = folder(t, { [file]: approved }, {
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
      const made = await planFor(api, "upload the folder batch", { folder: "batch" });
      const waiting = await run(api, made);
      assert.equal(waiting.status, "needs_confirmation");
      const stopped = await confirm(api, waiting);
      assert.deepEqual([stopped.status, stopped.stop?.reason, attempts], ["stopped", "uncertain", 1]);
      const sent = Buffer.concat(observed);
      if (changedAt > 0) assert.ok(sent.length > 0);
      assert.ok(sent.length <= Math.floor(changedAt / blockBytes) * blockBytes, "the altered block must be withheld entirely");
      assert.deepEqual(sent, approved.subarray(0, sent.length), "only authenticated original bytes may reach fetch");
      await assert.rejects(resume(api, stopped), { code: "run_not_waiting" });
      await assert.rejects(confirm(api, waiting), { code: "confirmation_mismatch" });
      const retry = await run(api, made);
      assert.deepEqual([retry.status, retry.stop?.reason, attempts], ["stopped", "uncertain_earlier", 1]);
    });
  }
});

test("records_read uses the same paging budget as the selected file manifest", async (t) => {
  const files = Object.fromEntries(Array.from({ length: 110 }, (_, index) => [
    `many/${"long-segment/".repeat(65)}${String(index).padStart(4, "0")}.csv`,
    "x",
  ]));
  const api = await corpusRuntime(t, service([]), { files_root: folder(t, files) });
  const call = await publicTools(t, api);
  const made = await planFor(api, "upload the folder many", { folder: "many" });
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
  const api = await corpusRuntime(t, service(calls), { files_root: folder(t, { [file]: body, "picked/b.csv": "other" }) });
  const call = await publicTools(t, api);
  const said = "upload picked/a.csv to the same path";
  const made = await answered(api, [upload], {
    set: false,
    preset: {
      [root]: { from: "person", said, file },
      "g1/path_parameters:itemRelativePath": { from: "person", said, value: file },
    },
  });
  const plan = await call(planTool, planArgs(made));
  assert.equal(plan.runnable, true);
  const waiting = await call(runTool, runArgs(made, plan));
  assert.equal(waiting.status, "needs_confirmation");
  assert.equal(waiting.file_set, undefined);
  assert.deepEqual(calls, []);
  const done = await call(runTool, { run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.stop));
  assert.deepEqual(calls.map((entry) => [entry.path, entry.streamed, entry.body]), [[file, true, body]]);
});

test("inventory yields at its configured limit and continues before starting file review", async (t) => {
  const count = runs.file_batch.inventory_entries + 1;
  const files = Object.fromEntries(Array.from({ length: count }, (_, index) => [`many/${String(index).padStart(5, "0")}.csv`, "x"]));
  const writes = [];
  const reviewed = [];
  const fixture = folder(t, files, {
    async *chunks(location, _signal, value) {
      reviewed.push(location);
      yield Buffer.from(value);
    },
  });
  const api = await corpusRuntime(t, service(writes), { files_root: fixture });
  const first = await run(api, await planFor(api, "upload the folder many", { folder: "many" }));
  assert.deepEqual([first.status, first.file_set.phase, first.file_set.files_found], ["paused", "inventory", count - 1]);
  assert.deepEqual(reviewed, []);
  const second = await resume(api, first);
  assert.deepEqual([second.run_id, second.status, second.file_set.phase, second.file_set.files_found], [first.run_id, "paused", "review", count]);
  assert.ok(reviewed.length > 0 && reviewed.length < count);
  assert.deepEqual(reviewed, Object.keys(files).slice(0, reviewed.length));
  assert.deepEqual(writes, []);
});

test("large previews retain the target and hashes and preserve the reviewed headers", async (t) => {
  const file = "picked/a.csv";
  const content = "a";
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: folder(t, { [file]: content }) });
  const call = await publicTools(t, api);
  const headers = ["x-ms-blob-content-type", "x-ms-blob-content-language", "x-ms-blob-cache-control"];
  const value = "x".repeat(Math.ceil(runs.file_batch.review_preview_bytes / headers.length));
  const extra = Object.fromEntries(headers.map((name) => [
    `g1/header_parameters:${name}`,
    { from: "person", said: value, value },
  ]));
  const made = await planFor(api, "upload the folder picked", { folder: "picked" }, extra);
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
  const records = Array.from({ length: runs.record_batch.work_items + 7 }, (_, index) => ({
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
  }, { files_root: folder(t, {}) });
  const call = await publicTools(t, api);
  const said = "upgrade every dataflow in the Migration workspace";
  const ref = "g1/body:dataflows[].id";
  const made = {
    goal: { operations: [operation], need: { said } },
    answers: {
      "g1/path_parameters:workspaceId": { from: "person", said, match: { displayName: "Migration" } },
      [ref]: { from: "person", said, set: "all" },
    },
  };
  const plan = await call(planTool, planArgs(made));
  assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
  const first = await call(runTool, runArgs(made, plan));
  const run_id = first.run_id;
  const firstBatch = Math.floor(runs.record_batch.work_items / limit);
  assert.deepEqual([first.status, first.record_set?.phase, first.record_set?.requests_reviewed, first.confirmation], ["paused", "review", firstBatch, undefined], JSON.stringify(first.stop));
  assert.deepEqual(writes, []);
  const waiting = await call(runTool, { run_id, continue: true });
  assert.deepEqual([waiting.run_id, waiting.status, waiting.confirmation?.set.count], [run_id, "needs_confirmation", records.length], JSON.stringify(waiting.stop));
  assert.equal(names.length, 2);
  const requests = Math.ceil(records.length / limit);
  assert.equal(waiting.confirmation.writes[0].requests, requests);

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

  const sent = await call(runTool, { run_id, confirm: waiting.confirmation.digest });
  assert.deepEqual([sent.run_id, sent.status, sent.record_set.phase], [run_id, "paused", "send"], JSON.stringify(sent.stop));
  assert.deepEqual(writes, expected.slice(0, firstBatch));
  const done = await call(runTool, { run_id, continue: true });
  assert.deepEqual([done.run_id, done.status], [run_id, "completed"], JSON.stringify(done.stop));
  assert.deepEqual(writes, expected);
});
