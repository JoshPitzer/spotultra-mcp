import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as apiOperations from "@spotultra/server-api-operations";
import { loadConfiguration } from "../dist/configuration/load.js";

const real = apiOperations.apiOperationsServer;
let published;
mock.module("@spotultra/server-api-operations", { exports: { ...apiOperations, apiOperationsServer: {
  ...real,
  get search_tool() { return published.search_tool; },
  get searchSchema() { return published.searchSchema; },
  get compactSearch() { return published.compactSearch; },
} } });
const { createApplication } = await import("../dist/composition/application.js");

async function configured(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "spotultra-search-schema-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return loadConfiguration(new URL("../dist/cli.mjs", import.meta.url).href, { home: join(directory, "state"), profile: join(directory, "profile.json") });
}

const schemaMissing = { code: "configuration_invalid", message: "No hosted server publishes the input schema for the dimensions argument of its operations search." };
const compactionMissing = { code: "configuration_invalid", message: "No hosted server publishes the compaction of its operations search replies." };
const rejectsWith = (promise, expected, label) => assert.rejects(promise, (error) => error.code === expected.code && error.message === expected.message, label);

test("a hosted server that declares an operations search but publishes no schema for its dimensions argument stops startup with the configured error", async (t) => {
  const configuration = await configured(t);
  const { dimensions: _dimensions, ...others } = real.searchSchema().properties;
  for (const searchSchema of [undefined, () => ({ ...real.searchSchema(), properties: others }), () => ({ type: "object" }), () => ({ ...real.searchSchema(), properties: { ...others, dimensions: true } })]) {
    published = { ...real, searchSchema };
    await rejectsWith(createApplication(configuration), schemaMissing, String(searchSchema));
  }
});

test("a hosted server that declares an operations search but publishes no compaction stops startup with the configured error", async (t) => {
  published = { ...real, compactSearch: undefined };
  await rejectsWith(createApplication(await configured(t)), compactionMissing);
});

test("startup stops with the configured error when no hosted server declares an operations search", async (t) => {
  published = { ...real, search_tool: undefined };
  await rejectsWith(createApplication(await configured(t)), schemaMissing);
});

test("the published schema and compaction are used as given", async (t) => {
  const stated = { type: "array", description: "stated by the server" };
  const compactSearch = (found) => found;
  published = { ...real, searchSchema: () => ({ type: "object", properties: { dimensions: stated } }), compactSearch };
  const application = await createApplication(await configured(t));
  t.after(() => application.close());
  assert.deepEqual(application.dimensions_schema, stated);
  assert.equal(application.compactSearch, compactSearch);
});
