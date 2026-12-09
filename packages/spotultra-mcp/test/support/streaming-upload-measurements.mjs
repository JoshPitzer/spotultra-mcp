import fs from "node:fs";
import fsPromises, { open, readdir, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, sep } from "node:path";

export async function filesUnder(folder) {
  const found = [];
  const walk = async (path) => {
    for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory()) await walk(join(path, entry.name));
      else found.push(join(path, entry.name));
    }
  };
  await walk(folder);
  return found;
}

export function sampleMemory(t, { collect, intervalMs }) {
  const retained = () => { collect(); const usage = process.memoryUsage(); return usage.heapUsed + usage.arrayBuffers; };
  const baseline = retained();
  let peak = baseline;
  const timer = setInterval(() => { peak = Math.max(peak, retained()); }, intervalMs).unref();
  t.after(() => clearInterval(timer));
  return () => { clearInterval(timer); peak = Math.max(peak, retained()); return peak - baseline; };
}

export async function watchedSpool(t, folder) {
  const watched = { writes: [], reads: [] };
  const inSpool = (path) => typeof path === "string" && path.startsWith(folder + sep);
  const probePath = join(dirname(dirname(folder)), "probe");
  const probe = await open(probePath, "w");
  const handles = Object.getPrototypeOf(probe);
  await probe.close();
  await rm(probePath);
  const append = handles.appendFile;
  t.mock.method(handles, "appendFile", function (data, ...rest) { watched.writes.push(Buffer.byteLength(data)); return append.call(this, data, ...rest); });
  const readSync = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (path, ...rest) => { const read = readSync(path, ...rest); if (inSpool(path)) watched.reads.push(Buffer.byteLength(read)); return read; });
  const readWhole = fsPromises.readFile;
  t.mock.method(fsPromises, "readFile", async (path, ...rest) => { const read = await readWhole(path, ...rest); if (inSpool(path)) watched.reads.push(Buffer.byteLength(read)); return read; });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return watched;
}
