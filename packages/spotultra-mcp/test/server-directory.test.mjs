import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { serverDirectory } from "../dist/composition/directory.js";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const runtime = JSON.parse(await readFile(join(packageRoot, "config", "runtime.json"), "utf8"));
const microsoft = [{ server_id: "microsoft/fabric-core", name: "Microsoft Fabric Core", version: "1.0.0", when: "Managing workspaces.", tools: ["list_workspaces"] }];

async function corpusWith(entries) {
  const root = await mkdtemp(join(tmpdir(), "server-directory-"));
  if (entries !== undefined) {
    for (const path of runtime.server_directory.corpus) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), JSON.stringify(entries));
    }
  }
  return root;
}

function configuration(corpusRoot, profile = {}) {
  return { profile, settings: { server_directory: runtime.server_directory }, package_root: packageRoot, ...(corpusRoot === undefined ? {} : { corpus_root: corpusRoot }) };
}

test("the server directory lists the corpus entries, then the package's own", async (t) => {
  const root = await corpusWith(microsoft);
  t.after(() => rm(root, { recursive: true, force: true }));
  const servers = await serverDirectory(configuration(root))();
  assert.deepEqual(servers.slice(0, 1), [{ server_id: "microsoft/fabric-core", when: "Managing workspaces.", tools: ["list_workspaces"] }]);
  const own = servers.find((entry) => entry.server_id === "spotultra/api-operations");
  assert.ok(own.tools.includes("operation_plan"));
  assert.equal(typeof own.when, "string");
});

test("a server the profile disables is not listed, whichever list names it", async (t) => {
  const root = await corpusWith(microsoft);
  t.after(() => rm(root, { recursive: true, force: true }));
  const listed = async (...disabled_servers) => (await serverDirectory(configuration(root, { disabled_servers }))()).map((entry) => entry.server_id);
  const every = await listed();
  assert.ok(every.includes("spotultra/query") && every.includes("microsoft/fabric-core"));
  for (const id of every) assert.deepEqual(await listed(id), every.filter((other) => other !== id));
  assert.deepEqual(await listed(...every), []);
});

test("a missing or malformed corpus file, or no corpus, leaves the directory undefined", async (t) => {
  const missing = await corpusWith(undefined);
  const malformed = await corpusWith([{ name: "no server_id" }]);
  t.after(() => Promise.all([missing, malformed].map((root) => rm(root, { recursive: true, force: true }))));
  assert.equal(await serverDirectory(configuration(missing))(), undefined);
  assert.equal(await serverDirectory(configuration(malformed))(), undefined);
  assert.equal(await serverDirectory(configuration(undefined))(), undefined);
});
