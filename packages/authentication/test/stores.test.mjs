import assert from "node:assert/strict";
import { mock, test } from "node:test";
import * as fs from "node:fs/promises";
import * as crypto from "node:crypto";
import { join } from "node:path";
import { authenticationConfig } from "../dist/config.js";

let state;
function step(name, ...args) {
  state.events.push([name, ...args]);
  state.hooks[name]?.();
  if (state.failures.includes(name)) throw state.error;
}
mock.module("node:crypto", { namedExports: { createHash: crypto.createHash, randomUUID: () => { step("uuid"); return "temporary-id"; } } });
mock.module("node:fs/promises", { namedExports: {
  lstat: fs.lstat,
  readFile: fs.readFile,
  mkdir: async (...args) => step("mkdir", ...args),
  open: async (...args) => {
    step("open", ...args);
    return {
      writeFile: async (...values) => step("write", ...values),
      sync: async () => step("sync"),
      close: async () => step("close"),
    };
  },
  rename: async (...args) => step("rename", ...args),
  unlink: async (...args) => step("unlink", ...args),
} });
const { writeGrants } = await import("../dist/grants.js");
const { writeSelection, selectionKey } = await import("../dist/selection.js");
const { files, errors } = authenticationConfig;

function setup(failures = []) {
  state = { events: [], hooks: {}, failures, error: new Error("synthetic failure") };
  return {
    identity: { directory: "initial-directory", selectionPath: "initial-selection", grantsPath: "initial-grants" },
    selection: { homeAccountId: "home", tenantId: "tenant", clientId: "client", authority: "authority", username: "user" },
    resources: { graph: ["scope"] },
  };
}

for (const store of [
  { name: "selection", write: ({ identity, selection }) => writeSelection(identity, selection), record: ({ selection }) => selection, error: errors.selection_unsaved },
  { name: "grants", write: ({ identity, selection, resources }) => writeGrants(identity, selection, resources), record: ({ selection, resources }) => ({ selection: selectionKey(selection), resources }), error: errors.grants_unsaved },
]) {
  test(`${store.name} writes with configured permissions and reads state at the original await boundaries`, async () => {
    const input = setup();
    state.hooks.mkdir = () => { input.identity.directory = "temporary-directory"; };
    state.hooks.open = () => { input.selection.homeAccountId = "updated-home"; };
    state.hooks.close = () => { input.identity[`${store.name}Path`] = "updated-target"; };
    await store.write(input);
    const temporary = join("temporary-directory", `temporary-id${files.temporary_suffix}`);
    assert.deepEqual(state.events, [
      ["mkdir", "initial-directory", { recursive: true, mode: files.directory_mode }],
      ["uuid"],
      ["open", temporary, files.write_flag, files.file_mode],
      ["write", JSON.stringify(store.record(input)), files.encoding],
      ["sync"],
      ["close"],
      ["rename", temporary, "updated-target"],
    ]);
  });

  test(`${store.name} leaves directory and temporary-name failures outside failure mapping`, async () => {
    for (const failure of ["mkdir", "uuid"]) {
      const input = setup([failure]);
      await assert.rejects(store.write(input), (error) => error === state.error);
      assert.equal(state.events.some(([name]) => name === "unlink"), false);
    }
  });

  test(`${store.name} cleans up write failures and preserves its own error code`, async () => {
    for (const failure of ["open", "write", "sync", "close", "rename"]) {
      for (const cleanupFails of [false, true]) {
        const input = setup(cleanupFails ? [failure, "unlink"] : [failure]);
        await assert.rejects(store.write(input), { code: store.error.code, message: store.error.message });
        const names = state.events.map(([name]) => name);
        assert.equal(names.at(-1), "unlink");
        assert.equal(names.includes("close"), failure !== "open");
        assert.equal(names.includes("rename"), failure === "rename");
      }
    }
  });

  test(`${store.name} closes and cleans up when record serialization fails`, async () => {
    const input = setup();
    input.selection.homeAccountId = input.selection;
    await assert.rejects(store.write(input), { code: store.error.code });
    assert.deepEqual(state.events.map(([name]) => name), ["mkdir", "uuid", "open", "close", "unlink"]);
  });
}
