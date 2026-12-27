import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test, { mock } from "node:test";
import { NpmFailure, NpmUnavailable } from "../dist/data/corpus-errors.js";

const settings = { ...JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8")).corpus, npm_command: { default: ["fixture", "leading"], [process.platform]: ["fixture", "leading"] } };
const calls = [];
let respond;
mock.module("node:child_process", { namedExports: { execFile: (command, args, options, callback) => {
  calls.push({ command, args, options });
  const { error = null, stdout = "", stderr = "" } = respond();
  callback(error, stdout, stderr);
} } });
const { createNpmCorpusPackage } = await import("../dist/data/corpus-npm.js");
const source = createNpmCorpusPackage(settings);
const failed = (stderr, extra = { code: 1 }) => () => ({ error: Object.assign(new Error("process failed"), extra), stderr });

function reset(handler) { calls.length = 0; respond = handler; }

test("a version is resolved from its number or tag, and anything npm could read as a range, option or path is refused unasked", async () => {
  reset(() => ({ stdout: "\"0.2.0\"\n" }));
  assert.equal(await source.resolve("latest"), "0.2.0");
  assert.equal(calls[0].command, "fixture");
  assert.deepEqual(calls[0].args.slice(0, 5), ["leading", "view", `${settings.package}@latest`, "version", "--json"]);
  assert.equal(calls[0].options.timeout, settings.timeout_ms);
  calls.length = 0;
  for (const requested of ["", "--force", "^0.1.0", ">=0.1.0", "0.1.0 && echo", "file:../x", "%PATH%", "a b"]) assert.equal(await source.resolve(requested), undefined, requested);
  assert.deepEqual(calls, []);
});

test("a version is read whether npm gives it as a string or as a list of one", async () => {
  for (const stdout of ["\"0.2.0\"", "[\"0.2.0\"]", "[\n  \"0.2.0\"\n]\n"]) {
    reset(() => ({ stdout }));
    assert.equal(await source.resolve("latest"), "0.2.0", stdout);
  }
});

test("a version npm does not have, or a range that names several, is unknown", async () => {
  for (const respondWith of [() => ({ stdout: "" }), () => ({ stdout: "[\"0.1.0\",\"0.1.1\"]" }), failed("npm error code E404\nnpm error 404 No match found"), failed("npm error code ETARGET\nnpm error notarget none")]) {
    reset(respondWith);
    assert.equal(await source.resolve("0"), undefined);
  }
});

test("a download runs in its own folder without scripts and names where npm put the package", async () => {
  reset(() => ({ stdout: "" }));
  assert.equal(await source.download("0.2.0", "/staging"), join("/staging", "node_modules", settings.package));
  const [{ args, options }] = calls;
  assert.equal(options.cwd, "/staging");
  assert.ok(args.includes(`${settings.package}@0.2.0`) && args.includes("--ignore-scripts") && args.includes("--prefix=."), args.join(" "));
});

test("npm failures keep their code, and a missing npm is told apart from a failing one", async () => {
  reset(failed("npm error code ENOTFOUND\nnpm error network request failed"));
  await assert.rejects(source.resolve("latest"), (error) => error instanceof NpmFailure && error.code === "ENOTFOUND" && !error.timed_out);
  reset(failed("", { code: null, killed: true }));
  await assert.rejects(source.resolve("latest"), (error) => error instanceof NpmFailure && error.timed_out);
  reset(failed("", { code: "ENOENT" }));
  await assert.rejects(source.resolve("latest"), NpmUnavailable);
  reset(failed("'npm' is not recognized as an internal or external command"));
  await assert.rejects(source.resolve("latest"), NpmUnavailable);
});
