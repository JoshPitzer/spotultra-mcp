import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, liveOperations } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

const runs = JSON.parse(readFileSync(new URL("../config/runs/limits.json", import.meta.url), "utf8"));
const settings = JSON.parse(readFileSync(new URL("../config/execution/settings.json", import.meta.url), "utf8"));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const content = (size, seed) => Buffer.from(Uint8Array.from({ length: size }, (_, index) => (index * 31 + seed) % 251));
const root = "g1/body:$root";
const upload = "onelake/15";

async function folder(t, files) {
  const base = await mkdtemp(join(tmpdir(), "sweep-file-sets-"));
  const home = join(base, "files");
  await mkdir(home);
  t.after(() => rm(base, { recursive: true, force: true }));
  for (const [path, bytes] of Object.entries(files)) {
    await mkdir(dirname(join(home, path)), { recursive: true });
    await writeFile(join(home, path), bytes);
  }
  return home;
}

function service(calls, refuse = () => false) {
  return async (url, init) => {
    if (init.method === "GET") return fakeService()(url, init);
    const path = decodeURIComponent(new URL(url).pathname).split("/").slice(3).join("/");
    const body = Buffer.from(await new Response(init.body).arrayBuffer());
    calls.push({ path, body, streamed: init.body instanceof ReadableStream });
    if (refuse(path)) return new Response(JSON.stringify({ error: { code: "PathConflict", message: "The specified path exists." } }), { status: 409, headers: { "content-type": "application/json" } });
    const variant = contractOf(upload).response.variants[0];
    return new Response(null, { status: variant.status, headers: Object.fromEntries((variant.headers?.members ?? []).filter((member) => member.always_present === true).map((member) => [member.name, "AAAAAAAAAAA="])) });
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
  await mkdir(join(home, "empty"));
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

test("a set of files is handled as a set of records is: the run stops at the first file the service refuses, or carries on past it with the confirmation's second digest and names it; a file over the size Microsoft documents stops the run before anything is sent", async (t) => {
  const calls = [];
  const home = await folder(t, { "in/a.csv": content(100, 1), "in/b.csv": content(200, 2), "in/c.csv": content(300, 3), "in/d.csv": content(400, 4), "big/a.csv": content(50, 5), "big/z.csv": "" });
  const policy = JSON.parse(readFileSync(new URL("../config/wire-policies.json", import.meta.url), "utf8")).operations[upload];
  await truncate(join(home, "big/z.csv"), policy.binary_max_bytes + 1);
  const api = await corpusRuntime(t, service(calls, (path) => path === "in/b.csv"), { files_root: home });
  const said = "upload every file in the folder in under its own path";
  const stopping = await run(api, await planFor(api, said, { folder: "in" }));
  const stopped = await confirm(api, stopping);
  assert.notEqual(stopped.status, "completed");
  assert.deepEqual(calls.map((call) => call.path), ["in/a.csv", "in/b.csv"]);
  calls.length = 0;
  const passing = await run(api, await planFor(api, said + ", and carry on past files that fail", { folder: "in" }));
  assert.equal(typeof passing.confirmation.skip_failures?.digest, "string");
  const passed = await confirm(api, passing, passing.confirmation.skip_failures.digest);
  assert.deepEqual(calls.map((call) => call.path), ["in/a.csv", "in/b.csv", "in/c.csv", "in/d.csv"]);
  assert.match(JSON.stringify(passed), /in\/b\.csv/u);
  assert.match(JSON.stringify(passed), /PathConflict/u);
  calls.length = 0;
  const over = await run(api, await planFor(api, "upload every file in the folder big under its own path", { folder: "big" }));
  assert.deepEqual([over.status, over.stop?.reason, over.stop?.facts?.error?.code, over.stop?.facts?.error?.file], ["stopped", "compose_refused", "file_too_large", "big/z.csv"], JSON.stringify(over.stop));
  assert.equal(calls.length, 0);
});

test("a set of files is bounded as every set a run writes to is: by the configured size of a set", async (t) => {
  const files = {};
  for (let index = 0; index <= runs.max_set_size; index += 1) files[`many/${String(index).padStart(4, "0")}.csv`] = "x";
  const calls = [];
  const api = await corpusRuntime(t, service(calls), { files_root: await folder(t, files) });
  const stopped = await run(api, await planFor(api, "upload every file in the folder many under its own path", { folder: "many" }));
  assert.deepEqual([stopped.status, stopped.stop?.reason], ["stopped", "set_too_large"], JSON.stringify(stopped.stop));
  assert.equal(calls.length, 0);
});
