import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createFileReader } from "../dist/src/storage/local.js";

async function write(root, path, content) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

async function listed(reader, folder) {
  const found = [];
  for await (const file of reader.list(folder)) if (file !== undefined) found.push([file.path, file.destination]);
  return found.sort();
}

test("a listed folder names its files inside the default folder by their path in it, and those of another folder by full path with a destination that starts at that folder", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "file-listing-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [data, outside] = [join(root, "files"), join(root, "outside")];
  await write(data, "exports/deep/a.csv", "a");
  await write(outside, "exports/deep/a.csv", "a");
  await write(outside, "exports/b.csv", "b");
  const reader = createFileReader(data);
  assert.deepEqual(await listed(reader, "exports"), [["exports/deep/a.csv", "exports/deep/a.csv"]]);
  assert.deepEqual(await listed(reader, join(outside, "exports")), [
    [join(outside, "exports/b.csv"), "exports/b.csv"],
    [join(outside, "exports/deep/a.csv"), "exports/deep/a.csv"],
  ].sort());
  const single = await reader.find(join(outside, "exports/deep/a.csv"));
  assert.deepEqual([single.path, single.destination], [join(outside, "exports/deep/a.csv"), "a.csv"]);
  for (const missing of ["absent", join(outside, "absent"), join(outside, "exports/b.csv")]) {
    await assert.rejects(listed(reader, missing), (error) => error.code === "file_reference_invalid" && error.details.reason === "not_found" && /The folder .* does not exist, or is not a folder/u.test(error.message));
  }
});
