import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { mock } from "node:test";
import { operationalStatus } from "../dist/presentation/onboarding-status.js";

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
let observe;
mock.module("../dist/onboarding/report.js", { namedExports: { statusReport: (...args) => observe(...args) } });
const { createOperationalStatus } = await import("../dist/onboarding/operational.js");

function fixture() {
  const configuration = { settings, entry_path: "/cli.mjs", authentication: { mode: "own-app" }, data_home: "/data", corpus_root: "/corpus" };
  const signIn = { account_selected: true, account: { username: "one@example.invalid" } };
  const report = { onboarding: { pending: [] }, authentication: signIn, sign_in: configuration.authentication, data: { state: "ready" }, install: { corpus_root: "/corpus" }, corpus: {}, directory_lookup: {} };
  const state = { current: configuration, signIn, available: true, version: "abc", calls: [] };
  const authentication = {};
  const inspector = {};
  observe = async (current, auth, corpus) => {
    assert.equal(current, state.current);
    assert.equal(auth, authentication);
    assert.equal(corpus, inspector);
    state.calls.push("report");
    return { ...report, authentication: state.signIn };
  };
  const options = {
    initial: { configuration, authentication: signIn },
    reload: async () => { state.calls.push("reload"); return state.current; },
    authenticate: (current) => { assert.equal(current, state.current); state.calls.push("authenticate"); return authentication; },
    corpus: {
      available: async (current) => { assert.equal(current, state.current); state.calls.push("available"); return state.available; },
      version: async (current) => { assert.equal(current, state.current); state.calls.push("version"); return state.version; },
      inspector,
    },
  };
  return { configuration, signIn, report, state, options };
}

test("startup snapshots only the supplied observation and live status reloads before reporting and comparing", async () => {
  const { configuration, report, state, options } = fixture();
  const status = await createOperationalStatus(options);
  assert.deepEqual(state.calls, ["available", "version"]);
  state.calls.length = 0;
  assert.deepEqual(await status(), operationalStatus(configuration, report, false));
  assert.deepEqual(state.calls, ["reload", "authenticate", "report", "available", "version"]);
});

test("each restart tuple member changes status while unrelated configuration and account fields do not", async () => {
  const changes = [
    (state) => { state.current = { ...state.current, authentication: { mode: "other" } }; },
    (state) => { state.current = { ...state.current, data_home: "/other" }; },
    (state) => { state.current = { ...state.current, corpus_root: "/other" }; },
    (state) => { state.available = false; },
    (state) => { state.version = "def"; },
    (state) => { state.signIn = { ...state.signIn, account_selected: false }; },
    (state) => { state.signIn = { ...state.signIn, account: { username: "two@example.invalid" } }; },
  ];
  for (const change of changes) {
    const { state, options } = fixture();
    const status = await createOperationalStatus(options);
    change(state);
    const shown = await status();
    assert.equal(shown.restart_required, true);
    assert.equal(shown.operational, false);
    assert.equal(shown.to_do.at(-1).pending, settings.onboarding.restart_step);
  }
  const { state, options } = fixture();
  const status = await createOperationalStatus(options);
  state.current = { ...state.current, home: "/changed", unrelated: true };
  state.signIn = { ...state.signIn, configured: false, unrelated: true };
  assert.equal((await status()).restart_required, false);
});

test("missing configuration and account values normalize to null and snapshots retain serialized values", async () => {
  const { configuration, signIn, state, options } = fixture();
  delete configuration.data_home;
  delete configuration.corpus_root;
  delete signIn.account_selected;
  delete signIn.account;
  const status = await createOperationalStatus(options);
  state.current = { ...configuration, data_home: null, corpus_root: null };
  state.signIn = { account_selected: null, account: null };
  assert.equal((await status()).restart_required, false);
  configuration.authentication.mode = "changed";
  assert.equal((await status()).restart_required, true);
});

test("configuration fields read before corpus awaits and account fields read after them at startup and live", async () => {
  const { configuration, signIn, state, options } = fixture();
  options.corpus.available = async () => {
    configuration.data_home = "/after-available";
    configuration.authentication.mode = "mutated-during-await";
    signIn.account_selected = false;
    return true;
  };
  options.corpus.version = async () => {
    configuration.corpus_root = "/after-version";
    signIn.account = { username: "after@example.invalid" };
    return "abc";
  };
  const status = await createOperationalStatus(options);
  state.current = { ...configuration, authentication: { mode: "before-live-await" }, data_home: "/data", corpus_root: "/corpus" };
  state.signIn = { account_selected: true, account: { username: "before-live@example.invalid" } };
  options.corpus.available = async () => {
    state.current.data_home = "/live-after-available";
    state.current.authentication.mode = "mutated-during-await";
    state.signIn.account_selected = false;
    return true;
  };
  options.corpus.version = async () => {
    state.current.corpus_root = "/live-after-version";
    state.signIn.account = { username: "after@example.invalid" };
    return "abc";
  };
  assert.equal((await status()).restart_required, false);
  state.current = { ...configuration, authentication: { mode: "mutated-during-await" }, data_home: "/data", corpus_root: "/corpus" };
  state.signIn = { account_selected: false, account: { username: "after@example.invalid" } };
  options.corpus.available = async () => true;
  options.corpus.version = async () => "abc";
  assert.equal((await status()).restart_required, false);
});

test("live reload, report and corpus failures propagate", async () => {
  for (const stage of ["reload", "report", "available", "version"]) {
    const { options } = fixture();
    const status = await createOperationalStatus(options);
    const failure = new Error(stage);
    const fail = async () => { throw failure; };
    if (stage === "report") observe = fail;
    else if (stage === "reload") options.reload = fail;
    else options.corpus[stage] = fail;
    await assert.rejects(status(), (error) => error === failure);
  }
});
