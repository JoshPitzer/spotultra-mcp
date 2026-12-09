import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { mock } from "node:test";
import { serverRegistration, serverEntry } from "../dist/onboarding/registration.js";
import { operationalStatus, onboardingNotice } from "../dist/presentation/onboarding-status.js";

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const configuration = {
  settings, entry_path: "/install/cli.mjs", identity: { name: "test", version: "0" },
  home: "/state", profile_path: "/profile.json", data_home: "/data", corpus_root: "/corpus",
  home_explicit: true, profile_explicit: true, data_source: "option", corpus_source: "option",
  authentication: { mode: "own-app" }, lookup_kinds: {}, sign_in: { settings: { resources: {} } },
};
const calls = [];
const location = { state: "ready", data_root: "/data", recorded_in: "/record.json" };
const signIn = { configured: true, account_selected: true, account: { username: "test@example.invalid" } };
const corpus = { state: "ready", root: "/corpus", value_sources: { status: "available", detail: "omit" }, in_kind: {}, capability_gaps: { status: "unavailable" }, detail: "omit" };
mock.module("../dist/data/status.js", { namedExports: { dataLocationState: async () => { calls.push("location"); return location; } } });
mock.module("../dist/onboarding/auth-dependencies.js", { namedExports: { authDependencies: async () => { calls.push("dependencies"); return {}; } } });
mock.module("../dist/data/sync-notice.js", { namedExports: { findSyncFolder: async () => { calls.push("sync"); return undefined; } } });
mock.module("../dist/data/long-paths.js", { namedExports: {
  windowsLongPaths: async () => { calls.push("windows"); return undefined; },
  longPathRisk: () => { calls.push("risk"); return undefined; },
} });
mock.module("../dist/data/corpus.js", { namedExports: { corpusStatus: async () => { calls.push("corpus"); return corpus; } } });
const state = await import("../dist/onboarding/state.js");

test("state forwards the existing registration and presentation exports", () => {
  assert.equal(state.serverRegistration, serverRegistration);
  assert.equal(state.serverEntry, serverEntry);
  assert.equal(state.operationalStatus, operationalStatus);
  assert.equal(state.onboardingNotice, onboardingNotice);
});

test("registration keeps location option order and excludes defaults and absent values", () => {
  const options = settings.cli.options;
  assert.deepEqual(serverRegistration(configuration), {
    name: settings.onboarding.server.name, command: settings.onboarding.server.command,
    args: [configuration.entry_path, options.home, "/state", options.profile, "/profile.json", options.data_home, "/data", options.corpus_root, "/corpus"],
  });
  for (const data_source of [undefined, "record"]) {
    for (const corpus_source of [undefined, "installed"]) {
      assert.deepEqual(serverEntry({ ...configuration, home_explicit: false, profile_explicit: false, data_source, corpus_source }).args, [configuration.entry_path]);
    }
  }
  assert.deepEqual(serverEntry({ ...configuration, home: undefined, profile_path: undefined, data_home: undefined, corpus_root: undefined }).args, [configuration.entry_path]);
});

test("status gathers each live observation once in the existing order and presentation adds no calls", async () => {
  calls.length = 0;
  const report = await state.statusReport(configuration, { status: async () => { calls.push("authentication"); return signIn; } }, {});
  assert.deepEqual(calls, ["location", "authentication", "dependencies", "sync", "windows", "risk", "corpus"]);
  assert.deepEqual(Object.keys(report), ["onboarding", "install", "server", "sign_in", "data", "corpus", "directory_lookup", "authentication"]);
  assert.equal(report.authentication, signIn);
  assert.deepEqual(report.onboarding.pending, []);
  const before = [...calls];
  const compact = operationalStatus(configuration, report, false);
  assert.equal(compact.operational, true);
  assert.equal(compact.restart_required, false);
  assert.equal(compact.to_do, undefined);
  assert.deepEqual(compact.corpus, { state: "ready", root: "/corpus", value_sources: "available", in_kind: null, capability_gaps: "unavailable" });
  const restart = operationalStatus(configuration, report, true);
  assert.equal(restart.operational, false);
  assert.equal(restart.restart_required, true);
  assert.deepEqual(restart.to_do, [{ pending: settings.onboarding.restart_step, action: settings.onboarding.restart }]);
  for (const [authentication, expected] of [[{}, ["data", "sign_in"]], [{ configured: true }, ["data", "account"]]]) {
    const pending = state.onboardingPending({ state: "missing" }, authentication);
    assert.deepEqual(pending, expected);
    const incomplete = operationalStatus(configuration, { ...report, onboarding: { pending } }, true);
    assert.deepEqual(incomplete.to_do.map((step) => step.pending), [...expected, settings.onboarding.restart_step]);
    assert.equal(incomplete.message, onboardingNotice(configuration, pending));
    assert.equal(Object.hasOwn(incomplete, "sign_in_option"), !pending.includes("sign_in"));
  }
  assert.deepEqual(calls, before);
});
