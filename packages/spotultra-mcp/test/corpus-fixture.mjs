import { copyServiceDiagnostics } from "../../../test/support/diagnostics-fixture.mjs";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const runtime = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));

const sourceConfig = async (name) => JSON.parse(await readFile(new URL(`../../server-core/config/sources/${name}.json`, import.meta.url), "utf8"));
const sourceShape = await sourceConfig("shape");
const sourceKeys = await sourceConfig("keys");
const sourceLayout = await sourceConfig("layout");

export const shippedRepository = runtime.corpus.repository;

let gitPresent = true;
try { execFileSync("git", ["--version"], { stdio: "ignore" }); } catch { gitPresent = false; }
export const gitSkip = gitPresent ? false : "git is not installed";

export function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=Spotultra Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8", env: isolatedGit({ ...process.env }) }).trim();
}

export async function temporary(t, prefix) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function write(root, path, content) {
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

export async function corpusRepository(t, { planes = { fabric: ["1"], "power-bi": ["2"] } } = {}) {
  const root = await temporary(t, "corpus-repository-");
  git(root, "init", "--quiet");
  await write(root, "index.json", JSON.stringify({ ids: {} }));
  for (const [plane, ids] of Object.entries(planes)) for (const id of ids) await addOperation(root, plane, id);
  await copyServiceDiagnostics(root);
  for (const path of runtime.server_directory.corpus) await write(root, path, "[]");
  for (const folder of Object.values(runtime.instructions_files.corpus)) await write(root, `${folder}/fixture-server/${runtime.instructions_files.server_file}${runtime.instructions_files.extension}`, "A fixture server.\n");
  await write(root, sourceLayout.rules_file, JSON.stringify(rules()));
  await write(root, "enum/1/enum.json", "{}");
  await write(root, "tools/build.sh", "echo never run\n");
  await write(root, "docs/notes.md", "notes\n");
  await write(root, "README.md", "readme\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "corpus");
  return root;
}

export async function emptyRepository(t) {
  const root = await temporary(t, "corpus-empty-");
  git(root, "init", "--quiet", "--bare");
  return root;
}

function isolatedGit(env, { protocols = "file", config = {} } = {}) {
  const result = { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: protocols };
  for (const name of Object.keys(result)) if (/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/u.test(name)) delete result[name];
  const entries = Object.entries(config);
  if (entries.length) {
    result.GIT_CONFIG_COUNT = String(entries.length);
    entries.forEach(([key, value], index) => {
      result[`GIT_CONFIG_KEY_${index}`] = key;
      result[`GIT_CONFIG_VALUE_${index}`] = value;
    });
  }
  return result;
}

export function cliEnvironment({ shippedTo, protocols, config = {}, extra = {} } = {}) {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  for (const name of Object.values(runtime.environment)) delete env[name];
  const rewrite = shippedTo === undefined ? {} : { [`url.${shippedTo}.insteadOf`]: shippedRepository };
  return isolatedGit({ ...env, ...extra }, { ...(protocols === undefined ? {} : { protocols }), config: { ...rewrite, ...config } });
}
