import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";

export async function dataFolder(t) {
  const root = await mkdtemp(join(tmpdir(), "spotultra-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const catalog = join(root, "catalog");
  const downloads = join(root, "downloads", "cli");
  await mkdir(catalog, { recursive: true });
  return { root, catalog, downloads };
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

export async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

export async function writePayload(folder, files, listed) {
  await mkdir(folder, { recursive: true });
  const parts = [];
  for (const [index, [path, content]] of Object.entries(files).entries()) {
    const file = String(index + 1).padStart(4, "0") + extname(path);
    await writeFile(join(folder, file), Buffer.isBuffer(content) ? content : JSON.stringify(content));
    parts.push({ path, file });
  }
  await writeFile(join(folder, "parts.json"), JSON.stringify(listed ?? { parts }));
}

export function projectWork(data, subject) {
  return join(data.catalog, "projects", subject.project_kind, subject.project, ".spotultra");
}

export function projectAnswers(data, subject) {
  return join(data.downloads, "project", subject.project_kind, subject.project);
}

export function interruptedStep(tool, status_tool, handle) {
  return { tool, status: "running", files: [], values: {}, handle, status_tool, wait_seconds: 10 };
}
