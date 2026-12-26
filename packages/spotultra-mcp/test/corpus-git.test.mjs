import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { mock } from "node:test";
import { classifyGitFailure, GitFailure, GitUnavailable } from "../dist/data/corpus-errors.js";

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8")).corpus;
const calls = [];
let respond = () => ({ stdout: "" });
mock.module("node:child_process", { namedExports: { execFile: (command, args, options, callback) => {
  calls.push({ command, args, options });
  const { error = null, stdout = "", stderr = "" } = respond(args);
  callback(error, stdout, stderr);
} } });
const { createGitCorpusRepository } = await import("../dist/data/corpus-git.js");
const failed = (stderr, code = 1, killed = false) => ({ error: Object.assign(new Error("process failed"), { code, killed }), stderr });

function reset(handler = () => ({ stdout: "" })) { calls.length = 0; respond = handler; }

test("Git clone and fetch preserve anonymous overrides, arguments and execution environment", async () => {
  reset();
  const configured = { ...settings, git_command: "fixture-git", timeout_ms: 123, max_buffer_bytes: 456, git_environment: { ...settings.git_environment, CORPUS_ADAPTER_TEST: "configured" } };
  const repository = createGitCorpusRepository(configured);
  await repository.clone(settings.repository, "/staging");
  await repository.fetch("/installed", settings.repository);
  await repository.clone("private-repository", "/private-staging");
  const anonymous = ["-c", "credential.helper=", "-c", "core.askPass=", "-c", "http.extraHeader=", "-c", `http.${settings.repository}.extraHeader=`];
  assert.deepEqual(calls.map(({ args }) => args), [
    [...anonymous, "clone", "--no-checkout", "--quiet", "--", settings.repository, "/staging"],
    [...anonymous, "-C", "/installed", "fetch", "--quiet", "--tags", "origin"],
    ["clone", "--no-checkout", "--quiet", "--", "private-repository", "/private-staging"],
  ]);
  for (const call of calls) {
    assert.equal(call.command, "fixture-git");
    assert.deepEqual(call.options, { timeout: 123, maxBuffer: 456, windowsHide: true, env: { ...process.env, ...configured.git_environment } });
  }
});

test("Git refs retain branch, tag and raw commit precedence and default HEAD handling", async () => {
  const repository = createGitCorpusRepository(settings);
  reset((args) => args.at(-1) === "refs/tags/pinned^{commit}" ? { stdout: "tag-commit\n" } : failed("not found"));
  assert.deepEqual(await repository.resolveRef("/installed", "pinned"), { found: true, reference: { label: "pinned", commit: "tag-commit" } });
  assert.deepEqual(calls.map(({ args }) => args.at(-1)), ["refs/remotes/origin/pinned^{commit}", "refs/tags/pinned^{commit}"]);
  reset((args) => args.includes("symbolic-ref") ? { stdout: "origin/main\n" } : { stdout: "default-commit\n" });
  assert.deepEqual(await repository.resolveRef("/installed", undefined), { found: true, reference: { label: "main", commit: "default-commit" } });
  assert.deepEqual(calls.map(({ args }) => args), [
    ["-C", "/installed", "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    ["-C", "/installed", "rev-parse", "--verify", "--quiet", "refs/remotes/origin/main^{commit}"],
  ]);
  reset(() => failed("not found"));
  assert.deepEqual(await repository.resolveRef("/installed", "missing"), { found: false, label: "missing" });
  assert.deepEqual(calls.map(({ args }) => args.at(-1)), ["refs/remotes/origin/missing^{commit}", "refs/tags/missing^{commit}", "missing^{commit}"]);
  assert.deepEqual(await repository.resolveRef("/installed", undefined), { found: false, label: "HEAD" });
});

test("Git execution keeps output trimming, failure classification and the existing ref-probe catch policy", async () => {
  const repository = createGitCorpusRepository(settings);
  reset(() => ({ stdout: "  commit\n\n" }));
  assert.equal(await repository.commit("/installed"), "  commit");
  reset(() => failed("", "ENOENT"));
  await assert.rejects(repository.commit("/installed"), GitUnavailable);
  assert.deepEqual(await repository.resolveRef("/installed", "pinned"), { found: false, label: "pinned" });
  reset(() => failed("first line\nlast line\n", null, true));
  await assert.rejects(repository.commit("/installed"), (error) => {
    assert.ok(error instanceof GitFailure);
    assert.equal(error.output, "first line\nlast line");
    assert.equal(error.timed_out, true);
    return true;
  });
});

test("Git failure reasons preserve timeout and access precedence without changing output", async () => {
  const configured = { ...settings, failure_output: { ...settings.failure_output, access: ["denied"], network: ["offline"] } };
  const repository = createGitCorpusRepository(configured);
  for (const [output, code, killed, reason] of [
    ["denied offline", null, true, "timeout"],
    ["denied offline", 1, false, "access"],
    ["offline", 1, false, "network"],
    ["unknown failure", 1, false, "other"],
    ["denied", "SIGNAL", true, "access"],
  ]) {
    reset(() => failed(output, code, killed));
    await assert.rejects(repository.fetch("/installed", "fixture"), (error) => {
      assert.ok(error instanceof GitFailure);
      assert.equal(classifyGitFailure(configured, error.output, error.timed_out), reason);
      assert.equal(error.output, output);
      return true;
    });
  }
});
