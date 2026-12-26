import { copyServiceDiagnostics } from "../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { corpusChange, corpusContent, corpusIndexFile, corpusRevision } from "@spotultra/server-api-operations";
import { checkCorpus, corpusStatus, setupCorpus, updateCorpus } from "../dist/data/corpus.js";
import { quoteArgument } from "../dist/shared/launcher.js";

const runtime = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const settings = runtime.corpus;
const directory = runtime.data.corpus_directory;
let gitPresent = true;
try { execFileSync("git", ["--version"], { stdio: "ignore" }); } catch { gitPresent = false; }
const skip = gitPresent ? false : "git is not installed";

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=Spotultra Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
}

async function write(root, path, content) {
  const target = join(root, path);
  await mkdir(join(target, ".."), { recursive: true });
  await writeFile(target, content);
}

async function repository(t, planes = { fabric: ["1"], "power-bi": ["2"] }) {
  const root = await mkdtemp(join(tmpdir(), "corpus-repo-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  git(root, "init", "--quiet", "-b", "main");
  await write(root, "index.json", JSON.stringify({ ids: Object.fromEntries(Object.entries(planes).map(([plane, ids]) => [plane, Object.fromEntries(ids.map((id) => [id, {}]))])) }));
  await copyServiceDiagnostics(root);
  await write(root, "cli/exchange/operations.yaml", "read_workspace:\n  workspace: fabric/1\n");
  for (const path of ["cli/exchange/deployment.json", "cli/exchange/schedules.json", "cli/exchange/responses.json", "cli/model/queries.json"]) await write(root, path, "{}");
  await write(root, "servers/microsoft/servers.json", "[]");
  await write(root, "cli/model/shape.yaml", "other: excluded\n");
  await write(root, "cli/exchange/tools.yaml", "other: excluded\n");
  await write(root, "cli/config/settings.yaml", "other: excluded\n");
  await write(root, "cli/README.md", "excluded\n");
  await write(root, "planning/value-source-rules.json", JSON.stringify({}));
  await write(root, "enum/1/enum.json", "{}");
  await write(root, "items/definition/1/definition.json", "{}");
  await write(root, "items/definition/1/parts/pages/{page}/page.json", "{}");
  for (const [plane, ids] of Object.entries(planes)) for (const id of ids) {
    const identity = { plane: plane === "fabric" ? "Fabric" : "PowerBI", spotultra_id: id, operation: "Things_Get", execution_identity: "either" };
    await write(root, `${plane}/${id}/operation-contract/operation-contract.json`, JSON.stringify({ document: "operation-contract", ...identity }));
    await write(root, `${plane}/${id}/execution-identity.json`, JSON.stringify({
      document: "operation-execution-identity", ...identity, delegated_scopes: { kind: "required", all_of: [{ any_of: ["Thing.Read.All"] }] },
    }));
  }
  await write(root, "tools/build.sh", "echo never run\n");
  await write(root, "docs/notes.md", "notes\n");
  await write(root, "README.md", "readme\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "corpus");
  return root;
}

async function dataRoot(t) {
  const root = await mkdtemp(join(tmpdir(), "spotultra-data-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function inspector(valid = () => true) {
  return {
    index_file: corpusIndexFile(),
    content: corpusContent,
    revision: corpusRevision,
    change: corpusChange,
    async inspect(root) {
      const ok = await valid(root);
      return ok ? { valid: true, operations: 2, value_sources: { status: "available" } } : { valid: false, operations: 0, value_sources: { status: "unavailable" }, problem: "fixture refused" };
    },
  };
}

function input(data, extra = {}) {
  return { data_root: data, directory, repository_explicit: true, update: false, program: "npx spotultra-mcp", settings, inspector: inspector(), ...extra };
}

const isolated = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "file:http" };

async function listening(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}/corpus.git`;
}

test("a first setup installs only the corpus content from git into spotultra-data/_operations", { skip }, async (t) => {
  const repo = await repository(t);
  const data = await dataRoot(t);
  const result = await setupCorpus(input(data, { repository: repo }));
  assert.equal(result.state, "installed", JSON.stringify(result));
  assert.equal(result.commit, git(repo, "rev-parse", "HEAD"));
  assert.equal(result.ref, "main");
  const installed = join(data, directory);
  const names = (await readdir(installed)).filter((name) => name !== ".git").sort();
  assert.deepEqual(names, ["cli", "enum", "fabric", "index.json", "items", "planning", "power-bi", "servers"]);
  assert.deepEqual(await readdir(join(installed, "planning")), ["value-source-rules.json"]);
  assert.deepEqual((await readdir(join(installed, "cli"))).sort(), ["exchange", "model"]);
  assert.deepEqual((await readdir(join(installed, "cli/exchange"))).sort(), ["deployment.json", "operations.yaml", "responses.json", "schedules.json"]);
  assert.deepEqual(await readdir(join(installed, "cli/model")), ["queries.json"]);
  assert.deepEqual(await readdir(join(installed, "servers/microsoft")), ["service-errors.json"]);
  assert.equal(await readFile(join(installed, "items/definition/1/parts/pages/{page}/page.json"), "utf8"), "{}");
  assert.equal((await readFile(join(installed, "cli/exchange/operations.yaml"), "utf8")).replaceAll("\r\n", "\n"), "read_workspace:\n  workspace: fabric/1\n");
  const identity = JSON.parse(await readFile(join(installed, "fabric/1/execution-identity.json"), "utf8"));
  assert.deepEqual(identity.delegated_scopes, { kind: "required", all_of: [{ any_of: ["Thing.Read.All"] }] });
  assert.equal(git(installed, "config", "--get", settings.ref_config_key), "main");
  assert.deepEqual((await readdir(data)).sort(), [directory]);
});

test("an installed corpus is left alone unless an update is asked for, and an update fast-forwards and adds new planes", { skip }, async (t) => {
  const repo = await repository(t);
  const data = await dataRoot(t);
  await setupCorpus(input(data, { repository: repo }));
  await write(repo, "index.json", JSON.stringify({ ids: { fabric: { 1: {} }, "power-bi": { 2: {} }, onelake: { 3: {} } } }));
  await write(repo, "onelake/3/operation-contract/operation-contract.json", "{}");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "onelake");
  const alone = await setupCorpus(input(data, { repository: repo }));
  assert.equal(alone.state, "left_alone");
  assert.equal((await readdir(join(data, directory))).includes("onelake"), false);
  const updated = await setupCorpus(input(data, { repository: repo, update: true }));
  assert.equal(updated.state, "updated", JSON.stringify(updated));
  assert.equal(updated.commit, git(repo, "rev-parse", "HEAD"));
  assert.ok((await readdir(join(data, directory))).includes("onelake"));
  const current = await setupCorpus(input(data, { repository: repo, update: true }));
  assert.equal(current.state, "current");
});

test("an update never discards local changes, local commits or a foreign or unmanaged folder", { skip }, async (t) => {
  const repo = await repository(t);
  const other = await repository(t);
  const data = await dataRoot(t);
  await setupCorpus(input(data, { repository: repo }));
  const installed = join(data, directory);
  await writeFile(join(installed, "index.json"), "edited locally");
  const changed = await setupCorpus(input(data, { repository: repo, update: true }));
  assert.equal(changed.error.code, "corpus_local_changes");
  assert.deepEqual(changed.error.files, ["index.json"]);
  assert.equal(await readFile(join(installed, "index.json"), "utf8"), "edited locally");
  git(installed, "checkout", "--quiet", "--", "index.json");
  const foreign = await setupCorpus(input(data, { repository: other, update: true }));
  assert.equal(foreign.error.code, "corpus_foreign_origin");
  await writeFile(join(installed, "index.json"), (await readFile(join(installed, "index.json"), "utf8")) + "\n");
  git(installed, "commit", "--quiet", "-am", "local");
  const committed = await setupCorpus(input(data, { repository: repo, update: true }));
  assert.equal(committed.error.code, "corpus_local_commits");
  const plain = await dataRoot(t);
  await mkdir(join(plain, directory));
  await writeFile(join(plain, directory, "keep.txt"), "mine");
  const unmanaged = await setupCorpus(input(plain, { repository: repo, update: true }));
  assert.equal(unmanaged.error.code, "corpus_not_repository");
  assert.equal(await readFile(join(plain, directory, "keep.txt"), "utf8"), "mine");
});

test("a corpus that fails validation is never installed, and a failed update returns to the previous commit", { skip }, async (t) => {
  const repo = await repository(t);
  const data = await dataRoot(t);
  const refused = await setupCorpus(input(data, { repository: repo, inspector: inspector(() => false) }));
  assert.equal(refused.error.code, "corpus_invalid");
  assert.match(refused.error.message, /fixture refused/u);
  assert.deepEqual(await readdir(data), []);
  const first = await setupCorpus(input(data, { repository: repo }));
  await write(repo, "planning/value-source-rules.json", JSON.stringify({ broken: true }));
  git(repo, "commit", "--quiet", "-am", "broken");
  const rejectBroken = inspector(async (root) => !(await readFile(join(root, "planning/value-source-rules.json"), "utf8")).includes("broken"));
  const undone = await setupCorpus(input(data, { repository: repo, update: true, inspector: rejectBroken }));
  assert.equal(undone.error.code, "corpus_update_invalid");
  assert.equal(git(join(data, directory), "rev-parse", "HEAD"), first.commit);
});

test("a pinned tag stays installed when its branch moves on", { skip }, async (t) => {
  const repo = await repository(t);
  git(repo, "tag", "v1");
  const data = await dataRoot(t);
  const installed = await setupCorpus(input(data, { repository: repo, ref: "v1" }));
  assert.equal(installed.ref, "v1");
  await write(repo, "docs/more.md", "more\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "more");
  const update = await setupCorpus(input(data, { repository: repo, update: true }));
  assert.equal(update.state, "current");
  assert.equal(update.commit, installed.commit);
  const missing = await setupCorpus(input(await dataRoot(t), { repository: repo, ref: "no-such-ref" }));
  assert.equal(missing.error.code, "corpus_ref_unknown");
});

test("without git, without a reachable repository or without a configured repository nothing is changed", { skip }, async (t) => {
  const repo = await repository(t);
  const data = await dataRoot(t);
  const noGit = await setupCorpus(input(data, { repository: repo, settings: { ...settings, git_command: join(data, "no-git-here") } }));
  assert.equal(noGit.error.code, "corpus_git_unavailable");
  const unreachable = await setupCorpus(input(data, { repository: join(data, "missing-repository") }));
  assert.equal(unreachable.error.code, "corpus_retrieve_failed");
  const unconfigured = await setupCorpus(input(data));
  assert.equal(unconfigured.state, "not_installed");
  assert.deepEqual(await readdir(data), []);
  const option = await setupCorpus(input(data, { repository: "--upload-pack=touch" }));
  assert.equal(option.state, "failed");
  assert.deepEqual(await readdir(data), []);
});

test("status reports the installed commit and source, and an explicit root that does not exist is reported, not replaced", { skip }, async (t) => {
  const repo = await repository(t);
  const data = await dataRoot(t);
  await setupCorpus(input(data, { repository: repo }));
  const installed = join(data, directory);
  const configuration = (root, source) => ({ corpus_root: root, corpus_source: source, settings: { corpus: settings } });
  const ready = await corpusStatus(configuration(installed, "installed"), inspector(), "npx spotultra-mcp");
  assert.equal(ready.state, "ready");
  assert.equal(ready.source, settings.sources.installed);
  assert.equal(ready.commit, git(repo, "rev-parse", "HEAD"));
  assert.equal(ready.ref, "main");
  assert.equal(ready.repository, repo);
  assert.equal(ready.local_changes, false);
  assert.equal(ready.update.update_available, false);
  assert.equal(ready.update.check_due, false);
  assert.ok(ready.update.last_checked);
  assert.ok(ready.next_step.includes("up to date"), ready.next_step);
  const missing = await corpusStatus(configuration(join(data, "nowhere"), "option"), inspector(), "npx spotultra-mcp");
  assert.equal(missing.state, "missing");
  assert.match(missing.next_step, /does not exist/u);
  const emptyData = await dataRoot(t);
  const absent = await corpusStatus({ ...configuration(join(emptyData, directory), "installed"), data_home: emptyData, corpus_repository: settings.repository }, inspector(), "npx spotultra-mcp");
  assert.equal(absent.state, "missing");
  assert.equal(absent.repository, settings.repository);
  assert.ok(absent.next_step.includes(`npx spotultra-mcp setup --data-home ${quoteArgument(emptyData)}`) && absent.next_step.includes(settings.repository), absent.next_step);
  const noData = await corpusStatus({ settings: { corpus: settings }, corpus_repository: settings.repository }, inspector(), "npx spotultra-mcp");
  assert.ok(noData.next_step.includes(" setup sets it up and installs the corpus") && noData.next_step.includes(settings.repository), noData.next_step);
  const noRepository = await corpusStatus({ ...configuration(join(emptyData, directory), "installed"), data_home: emptyData }, inspector(), "npx spotultra-mcp");
  assert.match(noRepository.next_step, /--corpus-repository <repository>/u);
});

test("a repository with no commits yet is reported as empty and leaves nothing behind", { skip }, async (t) => {
  const bare = await mkdtemp(join(tmpdir(), "corpus-empty-"));
  t.after(() => rm(bare, { recursive: true, force: true }));
  git(bare, "init", "--quiet", "--bare");
  const data = await dataRoot(t);
  const result = await setupCorpus(input(data, { repository: bare }));
  assert.equal(result.state, "failed");
  assert.equal(result.error.code, "corpus_empty");
  assert.ok(result.error.message.includes("no commits yet") && result.error.message.includes(`setup --data-home ${quoteArgument(data)}`), result.error.message);
  assert.deepEqual(await readdir(data), []);
});

test("a repository whose index cannot be read is refused as unusable instead of failing setup", { skip }, async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "corpus-noindex-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  git(repo, "init", "--quiet", "-b", "main");
  await write(repo, "corpus/index.json", "{}");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "nested");
  const data = await dataRoot(t);
  const result = await setupCorpus(input(data, { repository: repo }));
  assert.equal(result.error.code, "corpus_invalid", JSON.stringify(result));
  assert.deepEqual(await readdir(data), []);
});

test("an update follows the repository the corpus was installed from unless another is given explicitly", { skip }, async (t) => {
  const repo = await repository(t);
  const other = await repository(t);
  const data = await dataRoot(t);
  await setupCorpus(input(data, { repository: repo }));
  const shipped = await setupCorpus(input(data, { repository: other, repository_explicit: false, update: true }));
  assert.equal(shipped.state, "current", JSON.stringify(shipped));
  assert.equal(shipped.repository, repo);
  const explicit = await setupCorpus(input(data, { repository: other, update: true }));
  assert.equal(explicit.error.code, "corpus_foreign_origin");
});

test("git that macOS has not installed yet is reported as missing git", { skip }, async (t) => {
  const data = await dataRoot(t);
  const shim = join(await dataRoot(t), "git");
  await writeFile(shim, "#!/bin/sh\necho 'xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools), missing xcrun' >&2\nexit 1\n");
  await chmod(shim, 0o755);
  const result = await setupCorpus(input(data, { repository: "https://example.invalid/corpus.git", settings: { ...settings, git_command: shim } }));
  assert.equal(result.error.code, "corpus_git_unavailable");
  assert.match(result.error.message, /Install git/u);
});

test("the public corpus ignores a cached authorization header during clone and update checks", { skip }, async (t) => {
  const repo = await repository(t);
  git(repo, "update-server-info");
  const address = await listening(t, async (request, response) => {
    if (request.headers.authorization !== undefined) {
      response.writeHead(401);
      response.end();
      return;
    }
    const path = new URL(request.url, "http://127.0.0.1").pathname.slice("/corpus.git/".length);
    const body = await readFile(join(repo, ".git", path)).catch(() => undefined);
    response.writeHead(body === undefined ? 404 : 200);
    response.end(body);
  });
  const withCachedHeader = {
    ...settings,
    git_environment: {
      ...settings.git_environment,
      ...isolated,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `http.${address}.extraHeader`,
      GIT_CONFIG_VALUE_0: "Authorization: Bearer expired-test-token",
    },
  };

  const other = await setupCorpus(input(await dataRoot(t), { repository: address, settings: withCachedHeader }));
  assert.equal(other.error.reason, "access", JSON.stringify(other));

  const publicSettings = { ...withCachedHeader, repository: address };
  const data = await dataRoot(t);
  const installed = await setupCorpus(input(data, { repository: address, settings: publicSettings }));
  assert.equal(installed.state, "installed", JSON.stringify(installed));
  const check = maintained(data, { settings: { corpus: publicSettings } });
  const current = await checkCorpus(check);
  assert.equal(current.state, "up_to_date", JSON.stringify(current));
});

test("a repository that needs credentials fails with a plain reason and never prompts", { skip }, async (t) => {
  const address = await listening(t, (request, response) => { response.writeHead(401, { "WWW-Authenticate": "Basic realm=\"corpus\"" }); response.end(); });
  const scratch = await dataRoot(t);
  const marker = join(scratch, "asked");
  const asker = join(scratch, "ask.sh");
  await writeFile(asker, `#!/bin/sh\necho asked >> '${marker}'\nexit 1\n`);
  await chmod(asker, 0o755);
  const askers = { ...isolated, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.askPass", GIT_CONFIG_VALUE_0: asker, SSH_ASKPASS: asker };
  const { GIT_ASKPASS: _kept, ...withoutOverride } = settings.git_environment;
  const control = await setupCorpus(input(await dataRoot(t), { repository: address, settings: { ...settings, git_environment: { ...withoutOverride, ...askers } } }));
  assert.equal(control.error.code, "corpus_retrieve_failed");
  assert.ok(await stat(marker).then(() => true, () => false), "without the configured override git would have asked");
  await rm(marker);
  const data = await dataRoot(t);
  const result = await setupCorpus(input(data, { repository: address, settings: { ...settings, git_environment: { ...settings.git_environment, ...askers } } }));
  assert.equal(result.error.code, "corpus_retrieve_failed");
  assert.equal(result.error.reason, "access");
  assert.ok(result.error.message.includes(settings.messages.reasons.access) && result.error.message.includes(`setup --data-home ${quoteArgument(data)}`), result.error.message);
  assert.equal(await stat(marker).then(() => true, () => false), false);
  assert.deepEqual(await readdir(data), []);
});

test("an address that cannot be reached or does not answer is reported as a network problem", { skip }, async (t) => {
  const closed = await listening(t, () => {});
  const probe = createServer();
  const free = await new Promise((resolve) => probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); }));
  const unreachable = await setupCorpus(input(await dataRoot(t), { repository: `http://127.0.0.1:${free}/corpus.git`, settings: { ...settings, git_environment: { ...settings.git_environment, ...isolated } } }));
  assert.equal(unreachable.error.code, "corpus_retrieve_failed");
  assert.equal(unreachable.error.reason, "network", JSON.stringify(unreachable));
  assert.ok(unreachable.error.message.includes(settings.messages.reasons.network));
  const data = await dataRoot(t);
  const silent = await setupCorpus(input(data, { repository: closed, settings: { ...settings, timeout_ms: 1000, git_environment: { ...settings.git_environment, ...isolated } } }));
  assert.equal(silent.error.code, "corpus_retrieve_failed");
  assert.equal(silent.error.reason, "timeout", JSON.stringify(silent));
  assert.deepEqual(await readdir(data), []);
});

function maintained(data, extra = {}) {
  return { configuration: { settings: { corpus: settings }, corpus_root: join(data, directory), corpus_source: "installed", data_home: data, corpus_repository: settings.repository, ...extra }, program: "npx spotultra-mcp", inspector: inspector() };
}

async function commitAll(repo, label) {
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", label);
  return git(repo, "rev-parse", "HEAD");
}

test("an update reports what changed in terms of operations, and asks for a client restart", { skip }, async (t) => {
  const repo = await repository(t);
  const data = await dataRoot(t);
  await setupCorpus(input(data, { repository: repo }));
  await write(repo, "index.json", JSON.stringify({ ids: { fabric: { 1: {}, 5: {} } } }));
  await write(repo, "fabric/5/operation-contract/operation-contract.json", "{}");
  await write(repo, "fabric/1/operation-contract/operation-contract.json", "{\"changed\":true}");
  await rm(join(repo, "power-bi"), { recursive: true });
  await commitAll(repo, "add, change and remove");
  const result = await updateCorpus(maintained(data));
  assert.equal(result.state, "updated", JSON.stringify(result));
  assert.deepEqual([result.changes.added, result.changes.removed, result.changes.changed], [1, 1, 1]);
  assert.deepEqual(result.changes.examples, { added: ["fabric/5"], removed: ["power-bi/2"], changed: ["fabric/1"], retired: [] });
  assert.match(result.message, /1 operations added, 1 removed, 1 changed and 0 retired/u);
  assert.match(result.message, /must be restarted/u);
});

test("a check fetches and previews an update without changing the corpus, and status then reports it locally", { skip }, async (t) => {
  const repo = await repository(t);
  const data = await dataRoot(t);
  const first = await setupCorpus(input(data, { repository: repo }));
  const installed = join(data, directory);
  const current = await checkCorpus(maintained(data));
  assert.equal(current.state, "up_to_date", JSON.stringify(current));
  await write(repo, "index.json", JSON.stringify({ ids: { fabric: { 1: {} }, "power-bi": { 2: {} }, onelake: { 3: {} } } }));
  await write(repo, "onelake/3/operation-contract/operation-contract.json", "{}");
  const next = await commitAll(repo, "onelake");
  const found = await checkCorpus(maintained(data));
  assert.equal(found.state, "update_available", JSON.stringify(found));
  assert.equal(found.applicable, true);
  assert.equal(found.installed, first.commit);
  assert.equal(found.available, next);
  assert.equal(found.changes.added, 1);
  assert.match(found.message, /if they agree, run npx spotultra-mcp corpus update/u);
  assert.equal(git(installed, "rev-parse", "HEAD"), first.commit);
  assert.equal((await readdir(installed)).includes("onelake"), false);
  const configuration = maintained(data).configuration;
  const status = await corpusStatus(configuration, inspector(), "npx spotultra-mcp");
  assert.equal(status.update.update_available, true);
  assert.equal(status.update.available_commit, next);
  assert.match(status.next_step, /corpus update/u);
  git(installed, "config", settings.checked_config_key, "2000-01-01T00:00:00.000Z");
  git(installed, "update-ref", "refs/remotes/origin/main", first.commit);
  const due = await corpusStatus(configuration, inspector(), "npx spotultra-mcp");
  assert.equal(due.update.check_due, true);
  assert.equal(due.update.update_available, false);
  assert.match(due.next_step, /corpus check/u);
});

test("a check or update with local changes or commits never discards them and says why it cannot apply", { skip }, async (t) => {
  const repo = await repository(t);
  const data = await dataRoot(t);
  await setupCorpus(input(data, { repository: repo }));
  const installed = join(data, directory);
  await write(repo, "index.json", (await readFile(join(repo, "index.json"), "utf8")) + "\n");
  await commitAll(repo, "inventory");
  await writeFile(join(installed, "index.json"), "edited locally");
  const check = await checkCorpus(maintained(data));
  assert.equal(check.state, "update_available");
  assert.equal(check.applicable, false);
  assert.equal(check.blocked_by, "local_changes");
  const update = await updateCorpus(maintained(data));
  assert.equal(update.error.code, "corpus_local_changes");
  assert.match(update.error.message, /corpus update again/u);
  assert.equal(await readFile(join(installed, "index.json"), "utf8"), "edited locally");
});

test("check and update say plainly when the corpus is not installed, not managed by setup, or the repository cannot be reached", { skip }, async (t) => {
  const data = await dataRoot(t);
  const absent = await checkCorpus(maintained(data));
  assert.equal(absent.state, "not_installed");
  assert.ok(absent.message.includes(`setup --data-home ${quoteArgument(data)}`), absent.message);
  const external = await updateCorpus(maintained(data, { corpus_root: data, corpus_source: "option" }));
  assert.equal(external.state, "not_managed");
  const repo = await repository(t);
  await setupCorpus(input(data, { repository: repo }));
  git(join(data, directory), "remote", "set-url", "origin", join(data, "gone"));
  const unreachable = await checkCorpus(maintained(data));
  assert.equal(unreachable.error.code, "corpus_check_failed");
  assert.match(unreachable.error.message, /stays in use/u);
  const noGit = await updateCorpus({ ...maintained(data), configuration: { ...maintained(data).configuration, settings: { corpus: { ...settings, git_command: join(data, "no-git-here") } } } });
  assert.equal(noGit.error.code, "corpus_git_unavailable");
});

test("an update that retires an operation reports it as retired rather than changed", { skip }, async (t) => {
  const repo = await repository(t);
  const data = await dataRoot(t);
  await setupCorpus(input(data, { repository: repo }));
  const retired = { removed_on: "2026-10-01", evidence: "Removed by Microsoft.", replaced_by: [{ operation: "fabric/1" }] };
  await write(repo, "index.json", JSON.stringify({ ids: { fabric: { 1: {} }, "power-bi": { 2: { retired } } } }));
  await write(repo, "power-bi/2/operation-contract/operation-contract.json", "{\"retired\":true}");
  await commitAll(repo, "retire power-bi/2");
  const result = await updateCorpus(maintained(data));
  assert.equal(result.state, "updated", JSON.stringify(result));
  assert.equal(result.changes.retired, 1);
  assert.equal(result.changes.changed, 0);
  assert.deepEqual(result.changes.examples.retired, ["power-bi/2"]);
  assert.match(result.message, /0 changed and 1 retired by Microsoft/u);
});
