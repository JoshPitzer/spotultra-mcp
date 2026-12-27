import { copyServiceDiagnostics } from "../../../test/support/diagnostics-fixture.mjs";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

const runtime = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));

const sourceConfig = async (name) => JSON.parse(await readFile(new URL(`../../server-core/config/sources/${name}.json`, import.meta.url), "utf8"));
const sourceShape = await sourceConfig("shape");
const sourceKeys = await sourceConfig("keys");
const sourceLayout = await sourceConfig("layout");

export const corpusPackage = runtime.corpus.package;

export async function temporary(t, prefix) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

export async function write(root, path, content) {
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
}

function sample(type) {
  const at = type.indexOf(sourceShape.type_separator);
  const [head, rest] = at < 0 ? [type, ""] : [type.slice(0, at), type.slice(at + sourceShape.type_separator.length)];
  const names = sourceShape.type_names;
  if (head === names.text) return head;
  if (head === names.list) return [sample(rest)];
  if (head === names.keys_of) return Object.fromEntries(sourceShape.vocabularies[rest].map((key) => [key, key]));
  throw new Error(`the corpus fixture cannot build a value of type ${type} for the value-source rules`);
}

function rules() {
  const { required } = sourceShape.shapes[sourceShape.root_shapes.rules];
  return { ...Object.fromEntries(Object.entries(required).map(([key, type]) => [key, sample(type)])), [sourceKeys.document]: sourceShape.documents.rules };
}

export async function addOperation(root, plane, id) {
  const index = JSON.parse(await readFile(join(root, "index.json"), "utf8"));
  index.ids[plane] = { ...index.ids[plane], [id]: {} };
  await write(root, "index.json", JSON.stringify(index));
  const folder = `${plane}/${id}`;
  const identity = { plane, spotultra_id: String(id), operation: `Fixture_${id}`, execution_identity: "delegated_only" };
  await write(root, `${folder}/operation-contract/operation-contract.json`, JSON.stringify({ ...identity, method: "GET", path: `/v1/fixture/${id}`, host: "https://api.fabric.microsoft.com" }));
  await write(root, `${folder}/execution-identity.json`, JSON.stringify({
    document: "operation-execution-identity", ...identity, delegated_scopes: { kind: "unspecified" },
  }));
  await write(root, `${folder}/what-it-does.md`, "Reads a fixture.\n");
  await write(root, `${folder}/search-terms.md`, "fixture\n");
}

async function corpusContent(root, planes) {
  await write(root, "index.json", JSON.stringify({ ids: {} }));
  for (const [plane, ids] of Object.entries(planes)) for (const id of ids) await addOperation(root, plane, id);
  await copyServiceDiagnostics(root);
  for (const path of runtime.server_directory.corpus) await write(root, path, "[]");
  for (const folder of Object.values(runtime.instructions_files.corpus)) await write(root, `${folder}/fixture-server/${runtime.instructions_files.server_file}${runtime.instructions_files.extension}`, "A fixture server.\n");
  await write(root, sourceLayout.rules_file, JSON.stringify(rules()));
  await write(root, "enum/1/enum.json", "{}");
}

export async function listening(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}/`;
}

export async function corpusRegistry(t, { planes = { fabric: ["1"], "power-bi": ["2"] }, published = ["0.1.0"] } = {}) {
  const root = await temporary(t, "corpus-content-");
  const archives = await temporary(t, "corpus-registry-");
  const versions = new Map(), tags = {};
  await corpusContent(root, planes);
  const url = await listening(t, async (request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname).slice(1);
    if (path === corpusPackage && versions.size > 0) {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ name: corpusPackage, "dist-tags": tags, versions: Object.fromEntries([...versions].map(([version, integrity]) => [version, { name: corpusPackage, version, dist: { integrity, tarball: `${url}${corpusPackage}-${version}.tgz` } }])) }));
      return;
    }
    const archive = [...versions.keys()].find((version) => path === `${corpusPackage}-${version}.tgz`);
    response.writeHead(archive === undefined ? 404 : 200);
    response.end(archive === undefined ? "{}" : await readFile(join(archives, path)));
  });
  const registry = {
    root, url,
    withdraw() { versions.clear(); },
    async publish(version, tag = runtime.corpus.default_version) {
      await write(root, "package.json", JSON.stringify({ name: corpusPackage, version }));
      const [command, ...leading] = runtime.corpus.npm_command[process.platform] ?? runtime.corpus.npm_command.default;
      await execute(command, [...leading, "pack", "--ignore-scripts", "--loglevel=error", `--pack-destination=${archives}`], { cwd: root, env: npmEnvironment(process.env, url) });
      const archive = await readFile(join(archives, `${corpusPackage}-${version}.tgz`));
      versions.set(version, `sha512-${createHash("sha512").update(archive).digest("base64")}`);
      tags[tag] = version;
    },
  };
  for (const version of published) await registry.publish(version);
  return registry;
}

const caches = await realpath(await mkdtemp(join(tmpdir(), "corpus-npm-cache-")));
process.on("exit", () => rmSync(caches, { recursive: true, force: true }));

export function npmEnvironment(env, registry = "http://127.0.0.1:1/") {
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => !/^npm_config_/iu.test(name)));
  return { ...kept, npm_config_registry: registry, npm_config_userconfig: join(caches, "npmrc"), npm_config_cache: join(caches, createHash("sha256").update(registry).digest("hex")), npm_config_fetch_retries: "0", npm_config_prefer_online: "true" };
}

export function cliEnvironment({ registry, extra = {} } = {}) {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  for (const name of Object.values(runtime.environment)) delete env[name];
  return npmEnvironment({ ...env, ...extra }, registry?.url);
}
