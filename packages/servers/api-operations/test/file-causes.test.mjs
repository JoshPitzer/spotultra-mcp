import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import * as real from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { mock, test } from "node:test";

const failures = new Map();
const hooks = new Map();
const counted = new Map();
const hook = (key, run, after = 1) => hooks.set(key, { at: (counted.get(key) ?? 0) + after, run });
const calls = [];
const { default: realDefault, ...realNamed } = real;
const watched = Object.fromEntries(["realpath", "lstat", "stat", "readlink", "readdir"].map((name) => [name, async (path, ...rest) => {
  const at = String(path);
  calls.push({ name, path: at });
  try {
    const code = failures.get(`${name} ${at}`) ?? failures.get(at);
    if (code !== undefined) throw Object.assign(new Error(`${code}: refused by the test fixture`), { code });
    return await real[name](path, ...rest);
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
const { createApiOperationsRuntime } = await import("../dist/src/runtime.js");
const { createFileReader, sourcesConfig } = await import("@spotultra/server-core");
const { operationHandlers } = await import("../dist/src/server/operations.js");

const shape = sourcesConfig.shape;
const signal = new AbortController().signal;
const workspace = "00000000-0000-4000-8000-000000000001";
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded",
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
  await write(corpus, "routing-index.json", { entries: [] });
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

const setupAdvice = /setup/u;

async function clockPast(path) {
  const { ctimeNs } = await real.lstat(path, { bigint: true });
  for (;;) {
    const probe = await real.mkdtemp(join(tmpdir(), "file-causes-clock-"));
    const now = (await real.lstat(probe, { bigint: true })).ctimeNs;
    await real.rm(probe, { recursive: true, force: true });
    if (now > ctimeNs) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

test("an existing, accessible file in the folder for files to send is sent as its base64 content", async (t) => {
  const { call, fetched, data } = await setup(t);
  await write(data, "cover.bin", "cover bytes");
  const reply = await call("cover.bin");
  assert.equal(reply.error, undefined, JSON.stringify(reply));
  assert.deepEqual(fetched.map((request) => request.body.cover), [Buffer.from("cover bytes").toString("base64")]);
});

test("a missing file and a missing folder for files to send are reported as not found with ENOENT, before any Microsoft request", async (t) => {
  const missingFile = await setup(t);
  const file = refusal(await missingFile.call("absent.bin"));
  assert.deepEqual([file.code, file.reason, file.filesystem_code], ["file_reference_invalid", "not_found", "ENOENT"]);
  assert.match(file.message, /does not exist in the folder for files to send/u);
  assert.doesNotMatch(file.message, setupAdvice);
  assert.deepEqual(missingFile.fetched, []);
  const missingFolder = await setup(t, (dataRoot) => join(dataRoot, "never-created"));
  const folder = refusal(await missingFolder.call("absent.bin"));
  assert.deepEqual([folder.code, folder.reason, folder.filesystem_code], ["file_reference_invalid", "not_found", "ENOENT"]);
  assert.match(folder.message, /folder for files to send does not exist/u);
  assert.deepEqual(missingFolder.fetched, []);
});

test("a process without a configured folder for files to send is told so, distinguishable from a missing folder", async (t) => {
  const { call, fetched } = await setup(t, () => undefined);
  const reply = refusal(await call("cover.bin"));
  assert.deepEqual([reply.code, reply.reason, reply.filesystem_code], ["file_reference_invalid", "not_configured", undefined]);
  assert.match(reply.message, /No folder for files to send is configured/u);
  assert.deepEqual(fetched, []);
});

test("denied resolution of the configured folder for files to send is reported as access denied with EPERM or EACCES kept, without setup advice or the path: the folder is the configured root, so its cause, even one met at a folder above it, tells nothing about a path the caller chose", async (t) => {
  for (const code of ["EPERM", "EACCES"]) {
    const { call, fetched, data } = await setup(t);
    await write(data, "cover.bin", "cover bytes");
    failures.set(data, code);
    const reply = refusal(await call("cover.bin"));
    failures.clear();
    assert.deepEqual([reply.code, reply.reason, reply.filesystem_code], ["file_reference_invalid", "access_denied", code]);
    assert.match(reply.message, /denied access while resolving the folder for files to send/u);
    assert.doesNotMatch(reply.message, setupAdvice);
    assert.doesNotMatch(reply.text, /does not exist/u);
    assert.equal(reply.text.includes(data), false);
    assert.deepEqual(fetched, []);
  }
});

test("an existing file whose lstat the operating system denies is reported as access denied with EPERM or EACCES kept, without setup advice or the path: the walk from the resolved folder meets the denial at an entry it has established to be inside", async (t) => {
  for (const code of ["EPERM", "EACCES"]) {
    const { call, fetched, data } = await setup(t);
    await write(data, "cover.bin", "cover bytes");
    const location = join(await real.realpath(data), "cover.bin");
    failures.set(location, code);
    const reply = refusal(await call("cover.bin"));
    failures.clear();
    assert.deepEqual([reply.code, reply.reason, reply.filesystem_code], ["file_reference_invalid", "access_denied", code]);
    assert.match(reply.message, /denied access while resolving the file/u);
    assert.doesNotMatch(reply.message, setupAdvice);
    assert.equal(reply.text.includes(location), false);
    assert.deepEqual(fetched, []);
  }
});

test("a file whose realpath a sandbox refuses while lstat and stat succeed is sent: a caller's path is resolved by the walk, and realpath is called only on the configured folder", async (t) => {
  const { call, fetched, data } = await setup(t);
  await write(data, "cover.bin", "cover bytes");
  failures.set(`realpath ${join(await real.realpath(data), "cover.bin")}`, "EPERM");
  calls.length = 0;
  const reply = await call("cover.bin");
  assert.equal(reply.error, undefined, JSON.stringify(reply));
  assert.deepEqual([...new Set(calls.filter((call) => call.name === "realpath").map((call) => call.path))], [data]);
  assert.equal(fetched.length, 1);
});

test("any other filesystem failure met inside keeps its code as an unresolved cause and is never reported as missing", async (t) => {
  for (const code of ["ELOOP", "EIO"]) {
    const { call, fetched, data } = await setup(t);
    await write(data, "cover.bin", "cover bytes");
    failures.set(join(await real.realpath(data), "cover.bin"), code);
    const reply = refusal(await call("cover.bin"));
    failures.clear();
    assert.deepEqual([reply.code, reply.reason, reply.filesystem_code], ["file_reference_invalid", "unresolved", code]);
    assert.doesNotMatch(reply.message, /does not exist/u);
    assert.doesNotMatch(reply.message, setupAdvice);
    assert.deepEqual(fetched, []);
  }
});

test("a folder inside the folder for files to send that the process may not search, made with real permissions, is reported as access denied with EACCES: the walk meets the denial at an entry it has established to be inside", { skip: process.getuid?.() === 0 || (process.platform === "win32" && "chmod cannot deny searching a Windows folder") }, async (t) => {
  const { call, fetched, data } = await setup(t);
  await write(data, "locked/cover.bin", "cover bytes");
  await real.chmod(join(data, "locked"), 0o000);
  const reply = refusal(await call("locked/cover.bin"));
  assert.deepEqual([reply.code, reply.reason, reply.filesystem_code], ["file_reference_invalid", "access_denied", "EACCES"]);
  assert.deepEqual(fetched, []);
});

test("a path named outside the folder for files to send gets the same refusal whether it is missing, existing or denied: it does not start at the folder, so containment is never established and no cause is given", async (t) => {
  const { call, fetched, outside } = await setup(t);
  await write(outside, "present.bin", "present");
  await write(outside, "denied.bin", "denied");
  failures.set(join(outside, "denied.bin"), "EACCES");
  const replies = [];
  for (const name of ["absent.bin", "present.bin", "denied.bin"]) replies.push(refusal(await call(join(outside, name))));
  for (const reply of replies) {
    assert.equal(reply.code, "file_reference_invalid");
    assert.match(reply.message, /outside the folder for files to send/u);
    assert.equal(reply.reason, undefined);
    assert.equal(reply.filesystem_code, undefined);
  }
  assert.equal(new Set(replies.map((reply) => reply.message)).size, 1);
  assert.deepEqual(fetched, []);
});

function sameOutsideRefusal(replies) {
  for (const reply of replies) {
    assert.equal(reply.code, "file_reference_invalid", reply.text);
    assert.match(reply.message, /outside the folder for files to send/u, reply.text);
    assert.equal(reply.reason, undefined, reply.text);
    assert.equal(reply.filesystem_code, undefined, reply.text);
  }
  assert.equal(new Set(replies.map((reply) => reply.message)).size, 1);
}

const unprivileged = process.getuid?.() !== 0;

test("a link inside the folder that points out of it gives one outside refusal for an existing, a missing and a denied target: the link's text is read and found to leave the folder, so its target is never resolved and no cause is given", async (t) => {
  const { call, fetched, data, outside } = await setup(t);
  const resolvedData = await real.realpath(data);
  await write(outside, "present.bin", "present");
  await write(outside, "denied.bin", "denied");
  await write(outside, "locked/inner.bin", "inner");
  await real.symlink(relative(data, outside), join(data, "out"));
  await real.symlink(outside, join(data, "out-absolute"));
  await real.symlink(join(outside, "present.bin"), join(data, "file-present"));
  await real.symlink(join(outside, "absent.bin"), join(data, "file-absent"));
  await real.symlink(join(outside, "denied.bin"), join(data, "file-denied"));
  for (const folder of ["out", "out-absolute"]) failures.set(`realpath ${join(resolvedData, folder, "denied.bin")}`, "EACCES");
  failures.set(`realpath ${join(resolvedData, "file-denied")}`, "EPERM");
  if (unprivileged) await real.chmod(join(outside, "locked"), 0o000);
  const references = ["out/present.bin", "out/absent.bin", "out/denied.bin", "out-absolute/present.bin", "out-absolute/absent.bin", "out-absolute/denied.bin", "file-present", "file-absent", "file-denied", ...(unprivileged ? ["out/locked/inner.bin", "out/locked/absent.bin"] : [])];
  const replies = [];
  for (const reference of references) replies.push(refusal(await call(reference)));
  sameOutsideRefusal(replies);
  assert.deepEqual(fetched, []);
});

test("a chain of links is followed by its text: a chain that leaves the folder at any hop is refused as outside whatever its end, a chain that stays inside is sent or reports its missing end, and a loop is refused as outside because containment is never established", async (t) => {
  const { call, fetched, data, outside } = await setup(t);
  await write(data, "sub/cover.bin", "cover bytes");
  await write(outside, "present.bin", "present");
  await real.symlink("b", join(data, "a"));
  await real.symlink("sub", join(data, "b"));
  await real.symlink("d", join(data, "c"));
  await real.symlink(relative(data, outside), join(data, "d"));
  await real.symlink("loop-two", join(data, "loop-one"));
  await real.symlink("loop-one", join(data, "loop-two"));
  const inside = await call("a/cover.bin");
  assert.equal(inside.error, undefined, JSON.stringify(inside));
  const missing = refusal(await call("a/absent.bin"));
  assert.deepEqual([missing.code, missing.reason, missing.filesystem_code], ["file_reference_invalid", "not_found", "ENOENT"]);
  sameOutsideRefusal([refusal(await call("c/present.bin")), refusal(await call("c/absent.bin")), refusal(await call("loop-one/cover.bin"))]);
  assert.equal(fetched.length, 1);
});

test("a link to a path inside the folder, relative, absolute or in the configured spelling, is sent when its target exists and reports not found when it is missing: its text names a place inside, so containment is established without leaving the folder", async (t) => {
  const { call, fetched, data } = await setup(t);
  const resolvedData = await real.realpath(data);
  await write(data, "sub/cover.bin", "cover bytes");
  await real.symlink("sub", join(data, "in-relative"));
  await real.symlink(join(resolvedData, "sub"), join(data, "in-absolute"));
  await real.symlink(join(data, "sub"), join(data, "in-configured"));
  await real.symlink(join("sub", "absent.bin"), join(data, "gone-inside"));
  for (const link of ["in-relative", "in-absolute", "in-configured"]) {
    const composed = await call(`${link}/cover.bin`);
    assert.equal(composed.error, undefined, JSON.stringify(composed));
    const missing = refusal(await call(`${link}/absent.bin`));
    assert.deepEqual([missing.code, missing.reason, missing.filesystem_code], ["file_reference_invalid", "not_found", "ENOENT"], link);
  }
  const dangling = refusal(await call("gone-inside"));
  assert.deepEqual([dangling.code, dangling.reason, dangling.filesystem_code], ["file_reference_invalid", "not_found", "ENOENT"]);
  assert.equal(fetched.length, 3);
});

test("listing a folder through a link that leaves the folder gives one outside refusal whether the target exists or not, while a missing folder inside is reported as not found: listing resolves folders by the same walk", async (t) => {
  const { data, files, outside } = await setup(t);
  await real.mkdir(join(outside, "present"));
  await real.symlink(relative(data, outside), join(data, "out"));
  const reader = createFileReader(files);
  const listed = async (reference) => {
    try { for await (const entry of reader.list(reference)) void entry; return undefined; }
    catch (error) { return { code: error.code, reason: error.details?.reason, filesystem_code: error.details?.filesystem_code, message: error.message, text: JSON.stringify({ message: error.message, details: error.details }) }; }
  };
  sameOutsideRefusal([await listed("out"), await listed("out/present"), await listed("out/absent")]);
  const missing = await listed("absent-folder");
  assert.deepEqual([missing.code, missing.reason, missing.filesystem_code], ["file_reference_invalid", "not_found", "ENOENT"]);
});

function noCause(reply) {
  assert.equal(reply.reason, undefined, reply.text);
  assert.equal(reply.filesystem_code, undefined, reply.text);
}

test("a link retargeted right after the reader first touches it is judged only by the text the walk reads from it: retargeted from a missing outside file to an inside one it is sent, retargeted the other way it is refused as outside, and neither answer carries a cause about the outside target", async (t) => {
  const { call, fetched, data, outside } = await setup(t);
  const resolvedData = await real.realpath(data);
  await write(data, "sub/in.bin", "inside");
  const inside = join("sub", "in.bin");
  const away = join(relative(data, outside), "nope.bin");
  const link = join(data, "flip");
  const retarget = (text) => async () => { await real.rm(link); await real.symlink(text, link); };
  await real.symlink(away, link);
  hook(join(resolvedData, "flip"), retarget(inside));
  const inward = await call("flip");
  assert.equal(inward.error, undefined, JSON.stringify(inward));
  hook(join(resolvedData, "flip"), retarget(away));
  const outward = refusal(await call("flip"));
  sameOutsideRefusal([outward]);
  noCause(outward);
  assert.equal(fetched.length, 1);
});

test("a folder swapped for a link out of the folder after the walk stepped into it is refused as outside whether the outside target exists or not: before a cause or a result is given, every entry walked is checked to be the same entry and still not a link", async (t) => {
  const { call, fetched, data, outside } = await setup(t);
  const resolvedData = await real.realpath(data);
  await write(data, "sub/in.bin", "inside");
  await write(outside, "present.bin", "present");
  const folder = join(data, "sub");
  const swap = async () => { await real.rename(folder, join(data, "sub-away")); await real.symlink(relative(data, outside), folder); };
  const restore = async () => { await real.rm(folder); await real.rename(join(data, "sub-away"), folder); };
  const replies = [];
  for (const name of ["nope.bin", "present.bin"]) {
    hook(join(resolvedData, "sub"), swap);
    replies.push(refusal(await call(`sub/${name}`)));
    await restore();
  }
  sameOutsideRefusal(replies);
  replies.forEach(noCause);
  const unchanged = await call("sub/in.bin");
  assert.equal(unchanged.error, undefined, JSON.stringify(unchanged));
  assert.equal(fetched.length, 1);
});

test("a reference through a link out of the folder makes the same filesystem calls whether its target exists, is missing or is denied, and none on the target: the link's text decides, so the target is never consulted", async (t) => {
  const { call, fetched, data, outside } = await setup(t);
  const resolvedData = await real.realpath(data);
  const resolvedOutside = await real.realpath(outside);
  await write(outside, "present.bin", "present");
  await write(outside, "locked/inner.bin", "inner");
  if (unprivileged) await real.chmod(join(outside, "locked"), 0o000);
  failures.set(join(outside, "locked", "inner.bin"), "EACCES");
  failures.set(join(resolvedOutside, "locked", "inner.bin"), "EACCES");
  const targets = { present: "present.bin", missing: "missing.bin", denied: join("locked", "inner.bin") };
  for (const [name, file] of Object.entries(targets)) await real.symlink(join(relative(data, outside), file), join(data, `out-${name}`));
  const sequences = [];
  for (const name of Object.keys(targets)) {
    calls.length = 0;
    const reply = refusal(await call(`out-${name}`));
    sameOutsideRefusal([reply]);
    const mine = calls.filter((call) => [data, resolvedData, outside, resolvedOutside].some((root) => call.path === root || call.path.startsWith(root + "/")));
    assert.equal(mine.some((call) => call.path.startsWith(outside) || call.path.startsWith(resolvedOutside)), false, JSON.stringify(mine));
    sequences.push(mine.map((call) => `${call.name} ${call.path.replace(`out-${name}`, "out-*")}`));
  }
  assert.deepEqual(sequences[1], sequences[0]);
  assert.deepEqual(sequences[2], sequences[0]);
  assert.deepEqual(fetched, []);
});

test("a walked folder swapped for a link out of the folder and swapped back before the answer gives one changed-file refusal whether the outside target is missing, existing or denied: each walked entry is checked for the same identity and change time before any answer, and a rename changes the time", async (t) => {
  const { call, fetched, data, outside } = await setup(t);
  const resolvedData = await real.realpath(data);
  await write(data, "sub/x.bin", "inside");
  const folder = join(data, "sub");
  const away = join(data, "sub-away");
  const swap = async () => { await real.rename(folder, away); await real.symlink(relative(data, outside), folder); };
  const back = async () => { await real.rm(folder); await real.rename(away, folder); };
  const states = {
    missing: async () => { await real.rm(join(outside, "x.bin"), { force: true }); },
    existing: async () => { await write(outside, "x.bin", "the outside file, longer than the inside one"); },
    denied: async () => { await real.rm(join(outside, "x.bin"), { force: true }); failures.set(join(resolvedData, "sub", "x.bin"), "EACCES"); },
  };
  const replies = [];
  for (const prepare of Object.values(states)) {
    await prepare();
    await clockPast(folder);
    counted.clear();
    hook(`lstat ${join(resolvedData, "sub")}`, async () => { await swap(); hook(`lstat ${join(resolvedData, "sub", "x.bin")}`, back); });
    replies.push(refusal(await call("sub/x.bin")));
    failures.clear();
  }
  for (const reply of replies) {
    assert.equal(reply.code, "file_reference_invalid", reply.text);
    assert.match(reply.message, /changed while it was being opened/u, reply.text);
    noCause(reply);
  }
  assert.equal(new Set(replies.map((reply) => reply.message)).size, 1);
  const unchanged = await call("sub/x.bin");
  assert.equal(unchanged.error, undefined, JSON.stringify(unchanged));
  assert.equal(fetched.length, 1);
});

test("a folder that gains a file while it is being walked is told the file changed, not that it is outside the folder: only a different entry or a link makes a path outside", async (t) => {
  const { call, fetched, data } = await setup(t);
  const resolvedData = await real.realpath(data);
  await write(data, "sub/x.bin", "inside");
  await clockPast(join(data, "sub"));
  hook(`lstat ${join(resolvedData, "sub")}`, () => write(data, "sub/new.bin", "arrived during the call"));
  const reply = refusal(await call("sub/x.bin"));
  assert.equal(reply.code, "file_reference_invalid", reply.text);
  assert.match(reply.message, /changed while it was being opened/u, reply.text);
  noCause(reply);
  assert.deepEqual(fetched, []);
});

test("a listed folder swapped for a link out of the folder around its reading is refused as changed before any entry is returned, whether the outside folder holds entries or not: the walked entries are checked again after the folder is read", async (t) => {
  const { data, files, outside } = await setup(t);
  const resolvedData = await real.realpath(data);
  await write(data, "sub/x.bin", "inside");
  const folder = join(data, "sub");
  const away = join(data, "sub-away");
  const reader = createFileReader(files);
  const answers = [];
  for (const contents of [[], ["secret.bin", "other.bin"]]) {
    await real.rm(outside, { recursive: true, force: true });
    await real.mkdir(outside);
    for (const name of contents) await write(outside, name, name);
    await clockPast(folder);
    counted.clear();
    const key = join(resolvedData, "sub");
    hook(`lstat ${key}`, async () => { await real.rename(folder, away); await real.symlink(relative(data, outside), folder); }, 3);
    hook(`readdir ${key}`, async () => { await real.rm(folder); await real.rename(away, folder); });
    const seen = [];
    try { for await (const entry of reader.list("sub")) if (entry !== undefined) seen.push(entry.path); answers.push({ seen }); }
    catch (error) { answers.push({ seen, code: error.code, message: error.message, details: error.details }); }
  }
  for (const answer of answers) {
    assert.deepEqual(answer.seen, [], JSON.stringify(answer));
    assert.match(answer.message ?? "", /changed while it was being opened/u, JSON.stringify(answer));
    assert.equal(answer.details, undefined, JSON.stringify(answer));
  }
  assert.equal(new Set(answers.map((answer) => answer.message)).size, 1);
});

test("an absolute reference in the configured or the real spelling of the folder is sent, also for a root configured through a symlinked parent: both spellings name the folder itself, so they are matched as text before the walk and nothing of the caller's is resolved", async (t) => {
  const parents = (dataRoot) => {
    mkdirSync(join(dataRoot, "real-parent", "files"), { recursive: true });
    symlinkSync(join(dataRoot, "real-parent"), join(dataRoot, "linked-parent"));
    return join(dataRoot, "linked-parent", "files");
  };
  for (const [name, folder] of [["the temporary folder as configured", undefined], ["a symlinked parent", parents]]) {
    const { call, fetched, files } = await (folder === undefined ? setup(t) : setup(t, folder));
    const resolvedFiles = await real.realpath(files);
    await write(files, "cover.bin", "cover bytes");
    for (const reference of ["cover.bin", join(files, "cover.bin"), join(resolvedFiles, "cover.bin")]) {
      const reply = await call(reference);
      assert.equal(reply.error, undefined, `${name}: ${reference}: ${JSON.stringify(reply)}`);
    }
    const missing = refusal(await call(join(resolvedFiles, "absent.bin")));
    assert.deepEqual([missing.code, missing.reason, missing.filesystem_code], ["file_reference_invalid", "not_found", "ENOENT"], name);
    assert.deepEqual(fetched.map((request) => request.body.cover), Array(3).fill(Buffer.from("cover bytes").toString("base64")), name);
  }
});

function aliased(dataRoot) {
  mkdirSync(join(dataRoot, "real-parent", "files"), { recursive: true });
  symlinkSync(join(dataRoot, "real-parent"), join(dataRoot, "alias-parent"));
  symlinkSync(join(dataRoot, "real-parent", "files"), join(dataRoot, "shortcut"));
  mkdirSync(join(dataRoot, "other", "files"), { recursive: true });
  return realpathSync(join(dataRoot, "real-parent", "files"));
}

test("an absolute reference in a third spelling of the folder, through an aliased parent or another link to the folder itself, is sent or reports its inside cause: each proper prefix is stat-ed and the first whose device and inode are the folder's is taken as the folder", async (t) => {
  const { call, fetched, files, dataRoot } = await setup(t, aliased);
  await write(files, "cover.bin", "cover bytes");
  for (const spelling of [files, join(dataRoot, "real-parent", "files"), join(dataRoot, "alias-parent", "files"), join(dataRoot, "shortcut")]) {
    const reply = await call(join(spelling, "cover.bin"));
    assert.equal(reply.error, undefined, `${spelling}: ${JSON.stringify(reply)}`);
    const missing = refusal(await call(join(spelling, "absent.bin")));
    assert.deepEqual([missing.code, missing.reason, missing.filesystem_code], ["file_reference_invalid", "not_found", "ENOENT"], spelling);
  }
  assert.deepEqual(fetched.map((request) => request.body.cover), Array(4).fill(Buffer.from("cover bytes").toString("base64")));
});

test("an absolute reference whose prefix is another folder of the same name is refused as outside whether its file exists or not, with the same calls and none on the file: a prefix is the folder only by device and inode, never by name", async (t) => {
  const { call, fetched, dataRoot } = await setup(t, aliased);
  await write(join(dataRoot, "other", "files"), "cover.bin", "not the folder for files to send");
  const sequences = [];
  const replies = [];
  for (const name of ["cover.bin", "absent.bin"]) {
    const reference = join(dataRoot, "other", "files", name);
    calls.length = 0;
    replies.push(refusal(await call(reference)));
    const mine = calls.filter((call) => call.path.startsWith(dataRoot) || call.path.startsWith(realpathSync(dataRoot)));
    assert.equal(mine.some((call) => call.path === reference || call.path.endsWith(join("other", "files", name))), false, JSON.stringify(mine));
    sequences.push(mine.map((call) => `${call.name} ${call.path}`));
  }
  sameOutsideRefusal(replies);
  replies.forEach(noCause);
  assert.deepEqual(sequences[1], sequences[0]);
  assert.deepEqual(fetched, []);
});
