import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, realpath, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfiguration } from "../dist/configuration/load.js";
import { createApplication } from "../dist/composition/application.js";

const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));

async function configured(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-authored-lifecycle-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configuration = await loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, {
    home: join(directory, "state"), data_home: join(directory, "spotultra-data"), profile: join(directory, "profile.json"),
  });
  await mkdir(configuration.data_home);
  const { corpus_root: _ignored, ...unconfigured } = configuration;
  return { directory, unconfigured };
}

const apiId = settings.authored_servers["api-operations"].id;

async function selectionError(application) {
  return application.gateway.execute({ mode: "call", server_id: apiId, tool: "operation_search", arguments: { query: "refresh history" } }).then(() => assert.fail("expected a refusal"), (error) => error);
}

test("an unconfigured corpus root fails only on selection and leaves other upstreams available", async (t) => {
  const { directory, unconfigured } = await configured(t);
  const application = await createApplication(unconfigured);
  t.after(() => application.close());
  assert.equal((await selectionError(application)).code, "corpus_root_unconfigured");
  assert.deepEqual(await readdir(directory), ["spotultra-data"]);
});

test("an explicit corpus root that does not exist fails on selection by name and is not replaced by the installed corpus", async (t) => {
  const { directory, unconfigured } = await configured(t);
  const application = await createApplication({ ...unconfigured, corpus_root: join(directory, "unavailable-corpus"), corpus_source: "option" });
  t.after(() => application.close());
  const error = await selectionError(application);
  assert.ok(error.code === "corpus_root_missing" && error.message.includes(join(directory, "unavailable-corpus")) && error.message.includes("--corpus-root"), JSON.stringify(error));
  assert.deepEqual(await readdir(directory), ["spotultra-data"]);
});

test("an installed corpus that is not there yet fails on selection with the instruction to run setup", async (t) => {
  const { unconfigured } = await configured(t);
  assert.equal(unconfigured.corpus_source, "installed");
  const application = await createApplication({ ...unconfigured, corpus_root: join(unconfigured.data_home, "_operations") });
  t.after(() => application.close());
  const error = await selectionError(application);
  assert.ok(error.code === "corpus_root_unconfigured" && error.message.includes(`setup --data-home ${unconfigured.data_home}`) && error.message.includes(unconfigured.corpus_repository), JSON.stringify(error));
});

test("a corpus folder without an index fails selection without affecting other upstreams", async (t) => {
  const { unconfigured } = await configured(t);
  const empty = await realpath(await mkdtemp(join(tmpdir(), "spotultra-empty-corpus-")));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const application = await createApplication({ ...unconfigured, corpus_root: empty, corpus_source: "option" });
  t.after(() => application.close());
  assert.equal((await selectionError(application)).code, "authored_server_unavailable");
});

const siblingCorpus = process.env.SPOTULTRA_TEST_CORPUS_ROOT ?? fileURLToPath(new URL("../../../../spotultra-corpus", import.meta.url));

const catalogErrors = JSON.parse(await readFile(new URL("../../gateway-core/config/catalog/errors.json", import.meta.url), "utf8"));

async function assertNotOffered(application, id) {
  const unknown = { code: catalogErrors.codes.server_not_found };
  await assert.rejects(application.gateway.execute({ mode: "call", server_id: id, tool: "deploy_item", arguments: {} }), unknown);
}

test("an offered authored server is hosted and called by its own id, and a hidden one is not offered", async (t) => {
  const { unconfigured } = await configured(t);
  const application = await createApplication({ ...unconfigured, corpus_root: siblingCorpus, corpus_source: "option" });
  t.after(() => application.close());
  await assertNotOffered(application, settings.authored_servers.cli.id);
  const api = await application.gateway.execute({ mode: "call", server_id: apiId, tool: "operation_search", arguments: { query: "refresh history" } });
  assert.equal(api.kind, "tool_result");
  assert.equal(api.server_id, apiId);
});

test("operations returns api-operations' operation search first page, and the CLI server is not offered", async (t) => {
  const { unconfigured } = await configured(t);
  const application = await createApplication({ ...unconfigured, corpus_root: siblingCorpus, corpus_source: "option" });
  t.after(() => application.close());
  const found = await application.gateway.operations({ query: "refresh history" });
  assert.equal(found.kind, "operation_search");
  assert.equal(found.server_id, settings.authored_servers["api-operations"].id);
  assert.equal(found.tool, "operation_search", JSON.stringify(found).slice(0, 400));
  assert.ok(Array.isArray(found.result.items) && found.result.items.length > 0, JSON.stringify(found).slice(0, 400));
  await assertNotOffered(application, settings.authored_servers.cli.id);
  t.diagnostic(`refresh history reply bytes: ${Buffer.byteLength(JSON.stringify(found))}`);
});

test("a server turned off in the profile is left out, and the other authored server stays available", async (t) => {
  const { unconfigured } = await configured(t);
  const application = await createApplication({ ...unconfigured, corpus_root: siblingCorpus, corpus_source: "option", profile: { ...unconfigured.profile, disabled_servers: [settings.authored_servers.cli.id] } });
  t.after(() => application.close());
  await assertNotOffered(application, settings.authored_servers.cli.id);
  const api = await application.gateway.execute({ mode: "call", server_id: apiId, tool: "operation_search", arguments: { query: "refresh history" } });
  assert.equal(api.kind, "tool_result");
});
