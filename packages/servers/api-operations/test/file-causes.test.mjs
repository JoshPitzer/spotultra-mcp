import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import * as real from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { mock, test } from "node:test";

const failures = new Map();
const hooks = new Map();
const counted = new Map();
const hook = (key, run, after = 1) => hooks.set(key, { at: (counted.get(key) ?? 0) + after, run });
const { default: realDefault, ...realNamed } = real;
const originals = { stat: real.stat, readdir: real.readdir };
const watched = Object.fromEntries(["stat", "readdir"].map((name) => [name, async (path, ...rest) => {
  const at = String(path);
  try {
    const code = failures.get(`${name} ${at}`) ?? failures.get(at);
    if (code !== undefined) throw Object.assign(new Error(`${code}: refused by the test fixture`), { code });
    return await originals[name](path, ...rest);
  } finally {
    for (const key of [`${name} ${at}`, at]) {
      const count = (counted.get(key) ?? 0) + 1;
      counted.set(key, count);
      const hook = hooks.get(key);
      if (hook === undefined || hook.at !== count) continue;
      hooks.delete(key);
      await hook.run();
    }
  }
}]));
mock.module("node:fs/promises", { defaultExport: realDefault, namedExports: { ...realNamed, ...watched } });
const { createApiOperationsRuntime } = await import("./support/runtime.mjs");
const { sourcesConfig } = await import("@spotultra/server-core");
const { createFileReader } = await import("../../../server-core/dist/src/storage/local.js");
const { operationHandlers } = await import("../dist/src/server/operations.js");

const shape = sourcesConfig.shape;
const signal = new AbortController().signal;
const workspace = "00000000-0000-4000-8000-000000000001";
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, same_record: lines, person: lines, content: lines, basis: "basis",
};
const contract = {
  document: "operation-contract", plane: "Fabric", spotultra_id: "344", operation: "Items_CreateItem", method: "POST", path: "/v1/workspaces/{workspaceId}/items", host: "api.fabric.microsoft.com", execution_identity: "delegated_only",
  path_parameters: { members: [{ name: "workspaceId", type: "string", required: true, format: "uuid" }] },
  body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [{ name: "displayName", type: "string", required: true }, { name: "cover", type: "string", required: false, format: "byte" }] },
  response: { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
};

async function write(root, path, content) {
  await real.mkdir(dirname(join(root, path)), { recursive: true });
  await real.writeFile(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
}

async function setup(t, folder = (dataRoot) => join(dataRoot, "files")) {
  const corpus = await real.mkdtemp(join(tmpdir(), "file-causes-corpus-"));
  const downloads = await real.mkdtemp(join(tmpdir(), "file-causes-downloads-"));
  const dataRoot = await real.mkdtemp(join(tmpdir(), "file-causes-data-"));
  const outside = await real.mkdtemp(join(tmpdir(), "file-causes-outside-"));
  await real.mkdir(join(dataRoot, "files"));
  t.after(async () => {
    failures.clear();
    hooks.clear();
    counted.clear();
    await real.chmod(join(outside, "locked"), 0o700).catch(() => {});
    await real.chmod(join(dataRoot, "files"), 0o700).catch(() => {});
    await real.chmod(join(dataRoot, "files", "locked"), 0o700).catch(() => {});
    await Promise.all([corpus, downloads, dataRoot, outside].map((path) => real.rm(path, { recursive: true, force: true })));
  });
  await write(corpus, "index.json", { ids: { fabric: { 344: { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" } } } });
  await write(corpus, "fabric/344/operation-contract/operation-contract.json", contract);
  await write(corpus, "fabric/344/execution-identity.json", {
    document: "operation-execution-identity", plane: contract.plane, spotultra_id: "344", operation: contract.operation,
    execution_identity: contract.execution_identity, delegated_scopes: { kind: "unspecified" },
  });
  await write(corpus, "fabric/344/what-it-does.md", `---\ncapability: items/item/create\npath: ${contract.path}\n---\n\n## What it does\n\nCreates an item.\n`);
  await write(corpus, "fabric/344/search-terms.md", "## Search terms\n\n1. create an item\n");
  await copyServiceDiagnostics(corpus);
  await write(corpus, "planning/value-source-rules.json", rules);
  const files = folder(dataRoot);
  const fetched = [];
  const runtime = await createApiOperationsRuntime({
    corpus_root: corpus, downloads_root: downloads, ...(files === undefined ? {} : { files_root: files }),
    invocation: async () => ({ tenant_id: "00000000-0000-4000-8000-000000000000", account_id: "tester" }), credentials: { acquire: async () => "test-token" },
    fetch: async (url, init) => { fetched.push({ url: String(url), body: JSON.parse(await new Response(init.body).text()) }); return new Response(JSON.stringify({ id: "new" }), { status: 201, headers: { "content-type": "application/json" } }); },
  });
  t.after(() => runtime.close());
  const call = (file) => operationHandlers.operation_call(runtime, {
    id: "fabric/344", input: { "path:workspaceId": workspace, "body:displayName": "Cover" }, from_file: { "body:cover": { file } },
  }, signal);
  return { call, fetched, data: join(dataRoot, "files"), files, dataRoot, outside };
}

function refusal(reply) {
  return { code: reply.error?.code ?? reply.code, reason: reply.reason, filesystem_code: reply.filesystem_code, message: reply.message ?? reply.error?.message, text: JSON.stringify(reply) };
}

const cover = Buffer.from("cover bytes").toString("base64");
const unprivileged = process.getuid?.() !== 0 && process.platform !== "win32";
const causeOf = (reply) => [reply.code, reply.reason, reply.filesystem_code];

test("a relative path is read from the default folder and a full path is read where it is, in the folder or not", async (t) => {
  const { call, fetched, data, outside } = await setup(t);
  await write(data, "sub/cover.bin", "cover bytes");
  await write(outside, "sub/cover.bin", "cover bytes");
  const references = ["sub/cover.bin", join(data, "sub/cover.bin"), join(await real.realpath(data), "sub/cover.bin"), join(outside, "sub/cover.bin"), join(relative(data, outside), "sub/cover.bin")];
  for (const reference of references) {
    const reply = await call(reference);
    assert.equal(reply.error, undefined, `${reference}: ${JSON.stringify(reply)}`);
  }
  assert.deepEqual(fetched.map((request) => request.body.cover), references.map(() => cover));
});

test("links are followed, in the default folder and out of it", async (t) => {
  const { call, fetched, data, outside } = await setup(t);
  await write(outside, "cover.bin", "cover bytes");
  await real.symlink(outside, join(data, "folder"));
  await real.symlink(join(outside, "cover.bin"), join(data, "file"));
  await real.symlink(join(outside, "absent.bin"), join(data, "dangling"));
  for (const reference of ["folder/cover.bin", "file"]) assert.equal((await call(reference)).error, undefined, reference);
  assert.deepEqual(causeOf(refusal(await call("dangling"))), ["file_reference_invalid", "not_found", "ENOENT"]);
  assert.deepEqual(fetched.map((request) => request.body.cover), [cover, cover]);
});

test("a full path needs no default folder, and a relative one says the folder is not configured or does not exist", async (t) => {
  for (const [folder, cause, says] of [
    [() => undefined, ["file_reference_invalid", "not_configured", undefined], /No default folder for files to send is configured.*cover\.bin needs a full path/u],
    [(dataRoot) => join(dataRoot, "never-created"), ["file_reference_invalid", "not_found", "ENOENT"], /default folder for files to send, .*never-created, does not exist/u],
  ]) {
    const { call, fetched, outside } = await setup(t, folder);
    await write(outside, "cover.bin", "cover bytes");
    const refused = refusal(await call("cover.bin"));
    assert.deepEqual(causeOf(refused), cause);
    assert.match(refused.message, says);
    assert.equal(fetched.length, 0);
    assert.equal((await call(join(outside, "cover.bin"))).error, undefined);
    assert.deepEqual(fetched.map((request) => request.body.cover), [cover]);
  }
});

test("a file that cannot be read is refused with its cause and the path that was tried, before any Microsoft request", async (t) => {
  const { call, fetched, data, outside } = await setup(t);
  for (const [reference, location] of [["cover.bin", join(data, "cover.bin")], [join(outside, "cover.bin"), join(outside, "cover.bin")]]) {
    const missing = refusal(await call(reference));
    assert.deepEqual(causeOf(missing), ["file_reference_invalid", "not_found", "ENOENT"]);
    assert.ok(missing.message.startsWith(`The file ${location} does not exist.`), missing.message);
    await write(dirname(location), "cover.bin", "cover bytes");
    for (const [code, reason] of [["EPERM", "access_denied"], ["EACCES", "access_denied"], ["ELOOP", "unresolved"], ["EIO", "unresolved"]]) {
      failures.set(location, code);
      const reply = refusal(await call(reference));
      failures.clear();
      assert.deepEqual(causeOf(reply), ["file_reference_invalid", reason, code]);
      assert.ok(reply.message.includes(location), reply.message);
      assert.doesNotMatch(reply.message, /does not exist/u);
    }
  }
  const folder = refusal(await call(outside));
  assert.equal(folder.message, `The path ${outside} names a folder or another kind of entry, not a file.`);
  assert.deepEqual(fetched, []);
});

test("a denied default folder is reported as the folder, not the file", async (t) => {
  const { call, fetched, data } = await setup(t);
  await write(data, "cover.bin", "cover bytes");
  failures.set(data, "EACCES");
  const reply = refusal(await call("cover.bin"));
  assert.deepEqual(causeOf(reply), ["file_reference_invalid", "access_denied", "EACCES"]);
  assert.ok(reply.message.includes(`default folder for files to send, ${data};`), reply.message);
  assert.deepEqual(fetched, []);
});

test("a folder the process may not search, made with real permissions, is reported as access denied", { skip: !unprivileged }, async (t) => {
  const { call, fetched, outside } = await setup(t);
  await write(outside, "locked/cover.bin", "cover bytes");
  await real.chmod(join(outside, "locked"), 0o000);
  assert.deepEqual(causeOf(refusal(await call(join(outside, "locked/cover.bin")))), ["file_reference_invalid", "access_denied", "EACCES"]);
  assert.deepEqual(fetched, []);
});

test("a file that exists but may not be opened, made with real permissions, is refused with its cause and path", { skip: !unprivileged }, async (t) => {
  const { call, fetched, outside } = await setup(t);
  const location = join(outside, "cover.bin");
  await write(outside, "cover.bin", "cover bytes");
  await real.chmod(location, 0o000);
  const reply = refusal(await call(location));
  assert.deepEqual(causeOf(reply), ["file_reference_invalid", "access_denied", "EACCES"]);
  assert.ok(reply.message.includes(location), reply.message);
  assert.deepEqual(fetched, []);
});

test("a file replaced after it was found is refused as changed", async (t) => {
  const { call, fetched, outside } = await setup(t);
  const location = join(outside, "cover.bin");
  await write(outside, "cover.bin", "cover bytes");
  await write(outside, "other.bin", "other bytes");
  hook(`stat ${location}`, () => real.rename(join(outside, "other.bin"), location), 2);
  const reply = refusal(await call(location));
  assert.equal(reply.code, "file_changed", reply.text);
  assert.deepEqual(fetched, []);
});

async function listed(reader, folder) {
  const found = [];
  for await (const file of reader.list(folder)) if (file !== undefined) found.push([file.path, file.destination]);
  return found.sort();
}

test("a listed folder names its files inside the default folder by their path in it, and those of another folder by full path with a destination that starts at that folder", async (t) => {
  const { files, data, outside } = await setup(t);
  await write(data, "exports/deep/a.csv", "a");
  await write(outside, "exports/deep/a.csv", "a");
  await write(outside, "exports/b.csv", "b");
  const reader = createFileReader(files);
  assert.deepEqual(await listed(reader, "exports"), [["exports/deep/a.csv", "exports/deep/a.csv"]]);
  assert.deepEqual(await listed(reader, join(outside, "exports")), [
    [join(outside, "exports/b.csv"), "exports/b.csv"],
    [join(outside, "exports/deep/a.csv"), "exports/deep/a.csv"],
  ].sort());
  const single = await reader.find(join(outside, "exports/deep/a.csv"));
  assert.deepEqual([single.path, single.destination], [join(outside, "exports/deep/a.csv"), "a.csv"]);
  for (const missing of ["absent", join(outside, "absent"), join(outside, "exports/b.csv")]) {
    await assert.rejects(listed(reader, missing), (error) => error.code === "file_reference_invalid" && error.details.reason === "not_found" && /The folder .* does not exist, or is not a folder/u.test(error.message));
  }
});
