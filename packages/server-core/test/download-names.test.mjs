import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { save } from "../dist/src/execution/executor/response-storage/capture.js";
import { createDownloadWriter } from "../dist/src/storage/downloads.js";

const settings = JSON.parse(await readFile(new URL("../config/storage/downloads.json", import.meta.url), "utf8"));

async function saved(t, filenames) {
  const root = await mkdtemp(join(tmpdir(), "download-names-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = await createDownloadWriter(root).write({ body: new Blob(["content"]).stream(), plane: "power-bi", number: "7", filenames, media_type: "application/pdf" });
  return { file, listed: await readdir(join(root, "power-bi", "7")) };
}

test("a service file name that fits and holds no forbidden character is kept, with no original name", async (t) => {
  const { file, listed } = await saved(t, ["Sales report.pdf"]);
  assert.equal(file.filename, "Sales report.pdf");
  assert.equal(Object.hasOwn(file, "original_filename"), false);
  assert.deepEqual(listed, ["Sales report.pdf"]);
});

test("a long service file name is cut to the limit, keeps its extension, and records the original name", async (t) => {
  const original = `${"Quarterly sales report for every region ".repeat(3)}final.pdf`;
  const { file } = await saved(t, [original]);
  assert.ok(file.filename.length <= settings.max_name_characters, file.filename);
  assert.ok(file.filename.endsWith(".pdf"), file.filename);
  assert.equal(file.original_filename, original);
});

test("characters Windows cannot store, and trailing dots and spaces, are replaced or removed, and the original name is recorded", async (t) => {
  const original = 'Q1: "sales" <draft> | east*west?.pdf';
  const { file } = await saved(t, [original]);
  assert.equal(file.filename, "Q1_ _sales_ _draft_ _ east_west_.pdf");
  assert.equal(file.original_filename, original);
  const trailing = await saved(t, ["notes. . "]);
  assert.equal(trailing.file.filename, "notes");
  assert.equal(trailing.file.original_filename, "notes. . ");
});

test("a name of astral characters is cut by Windows path characters without splitting a character", async (t) => {
  const extension = ".json";
  const original = `${"😀".repeat(settings.max_name_characters)}${extension}`;
  const { file } = await saved(t, [original]);
  assert.ok(file.filename.length <= settings.max_name_characters, String(file.filename.length));
  assert.ok(file.filename.endsWith(extension));
  assert.equal((settings.max_name_characters - extension.length) % 2, 1);
  assert.equal([...file.filename.slice(0, -extension.length)].every((character) => character === "😀"), true);
});

test("a name taken twice gets a suffix within the limit, and the service's name is recorded", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "download-names-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const writer = createDownloadWriter(root);
  const write = (name) => writer.write({ body: new Blob(["content"]).stream(), plane: "power-bi", number: "7", filenames: [name], media_type: "application/pdf" });
  const short = "Sales report.pdf";
  assert.equal(Object.hasOwn(await write(short), "original_filename"), false);
  const again = await write(short);
  assert.match(again.filename, /^Sales report-[0-9a-f]{6}\.pdf$/u);
  assert.equal(again.original_filename, short);
  const long = `${"x".repeat(settings.max_name_characters + 10)}.pdf`;
  await write(long);
  const longAgain = await write(long);
  assert.ok(longAgain.filename.length <= settings.max_name_characters, longAgain.filename);
  assert.match(longAgain.filename, /-[0-9a-f]{6}\.pdf$/u);
  assert.equal(longAgain.original_filename, long);
});

test("a name with nothing left after cleaning falls back to the next candidate, then to the default", async (t) => {
  assert.equal((await saved(t, ["...", "response.json"])).file.filename, "response.json");
  assert.equal((await saved(t, [])).file.filename, settings.default_filename);
});

const names = [{ opening: "<", filename: "report.rdl" }, { opening: "PK", filename: "report.pbix" }];
const byteOrderMark = Buffer.from([0xef, 0xbb, 0xbf]);
for (const [what, chunks, namesByOpening, expected, headers = {}] of [
  ["an XML file", ["<?xml version=\"1.0\"?><Report/>"], names, "report.rdl"],
  ["an XML file after a byte order mark and a line break", [Buffer.concat([byteOrderMark, Buffer.from("\r\n<Report/>")])], names, "report.rdl"],
  ["an XML file whose byte order mark arrives byte by byte", [...byteOrderMark, "<", "R/>"].map((part) => typeof part === "number" ? Buffer.from([part]) : part), names, "report.rdl"],
  ["an XML file whose byte order mark is split after its second byte", [byteOrderMark.subarray(0, 2), Buffer.concat([byteOrderMark.subarray(2), Buffer.from("<Report/>")])], names, "report.rdl"],
  ["a package after a byte order mark split after its second byte", [byteOrderMark.subarray(0, 2), byteOrderMark.subarray(2), "PK"], names, "report.pbix"],
  ["a file that ends inside a byte order mark", [byteOrderMark.subarray(0, 2)], names, "response.bin"],
  ["an XML file that arrives byte by byte", ["", "<", "R", "/>"], names, "report.rdl"],
  ["a package that arrives byte by byte", ["P", "K", "\u0003\u0004"], names, "report.pbix"],
  ["a file that matches no opening", ["plain"], names, "response.bin"],
  ["a file shorter than an opening", ["P"], names, "response.bin"],
  ["an empty file", [], names, "response.bin"],
  ["an XML file of an operation without openings", ["<Report/>"], undefined, "response.bin"],
  ["a file the service names", ["<Report/>"], names, "Sales.rdl", { "content-disposition": "attachment; filename=\"Sales.rdl\"" }],
]) {
  test(`${what} is saved as ${expected}, byte for byte`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "names-by-opening-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const bytes = chunks.map((chunk) => Buffer.from(chunk));
    const body = ReadableStream.from(bytes);
    const file = await save({ input: { downloads: createDownloadWriter(root) } }, { operation: { entry: { provider: "power-bi", reference_id: "7" } } }, { status: 200, contract: { responseVariants: [{ status: 200, ...(namesByOpening && { namesByOpening }) }] } }, { status: 200, headers, body, media_type: "application/octet-stream" });
    assert.equal(file.filename, expected);
    assert.deepEqual(await readFile(file.path), Buffer.concat(bytes));
  });
}

test("a file of white space only is searched for an opening up to a bound, however it arrives, and is saved whole", async (t) => {
  const { max_bytes: bound } = JSON.parse(await readFile(new URL("../config/shared/text.json", import.meta.url), "utf8")).opening;
  const target = { status: 200, contract: { responseVariants: [{ status: 200, namesByOpening: names }] } };
  const plan = { operation: { entry: { provider: "power-bi", reference_id: "7" } } };
  for (const [size, expected] of [[bound - 1, "report.rdl"], [bound, "response.bin"]]) {
    for (const step of [1, 7, size + 1]) {
      const root = await mkdtemp(join(tmpdir(), "names-by-opening-"));
      t.after(() => rm(root, { recursive: true, force: true }));
      const whole = Buffer.from(`${" ".repeat(size)}<Report/>`);
      let read = 0;
      let readBeforeSaving;
      const writer = createDownloadWriter(root);
      const downloads = { ...writer, write: (...given) => { readBeforeSaving = read; return writer.write(...given); } };
      const body = new ReadableStream({ pull(controller) { if (read >= whole.length) controller.close(); else { controller.enqueue(whole.subarray(read, read + step)); read += step; } } }, { highWaterMark: 0 });
      const file = await save({ input: { downloads } }, plan, target, { status: 200, headers: {}, body, media_type: "application/octet-stream" });
      assert.equal(file.filename, expected, `${size} ${step}`);
      assert.ok(readBeforeSaving <= bound + step, `${readBeforeSaving}`);
      assert.deepEqual(await readFile(file.path), whole);
    }
  }
});
