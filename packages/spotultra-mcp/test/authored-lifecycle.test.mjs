import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfiguration } from "../dist/configuration/load.js";
import { createApplication } from "../dist/composition/application.js";

async function configured(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-authored-lifecycle-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configuration = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, {
    home: join(directory, "state"), data_home: join(directory, "spotultra-mcp-data"), profile: join(directory, "profile.json"),
  });
  const { corpus_root: _ignored, ...unconfigured } = configuration;
  return { directory, unconfigured };
}

test("an unconfigured corpus root fails only on selection and leaves other upstreams available", async (t) => {
  const { directory, unconfigured } = await configured(t);
  const application = await createApplication(unconfigured);
  t.after(() => application.close());
  const before = await application.gateway.execute({ mode: "search", query: "Spotultra API operations" });
  assert.equal(before.items[0].server_id, "spotultra/api-operations");
  await assert.rejects(application.gateway.execute({ mode: "search", server_id: "spotultra/api-operations" }), { code: "corpus_root_unconfigured" });
  const learn = await application.gateway.execute({ mode: "search", query: "Microsoft Learn" });
  assert.equal(learn.items[0].server_id, "microsoft/learn");
  assert.deepEqual(await readdir(directory), []);
});

test("a missing corpus does not affect startup or offline discovery and fails only on selection", async (t) => {
  const { directory, unconfigured } = await configured(t);
  const application = await createApplication({ ...unconfigured, corpus_root: join(directory, "unavailable-corpus") });
  t.after(() => application.close());
  const before = await application.gateway.execute({ mode: "search", query: "Spotultra API operations" });
  assert.equal(before.items[0].server_id, "spotultra/api-operations");
  assert.deepEqual(await readdir(directory), []);
  await assert.rejects(application.gateway.execute({ mode: "search", server_id: "spotultra/api-operations" }), { code: "authored_server_unavailable" });
  const learn = await application.gateway.execute({ mode: "search", query: "Microsoft Learn" });
  assert.equal(learn.items[0].server_id, "microsoft/learn");
  await assert.rejects(application.gateway.execute({ mode: "search", server_id: "spotultra/api-operations" }), { code: "authored_server_unavailable" });
  assert.deepEqual(await readdir(directory), []);
});
