import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { contentWriter, fillingWriter } from "../dist/src/execution/content.js";

const { written } = JSON.parse(readFileSync(new URL("../config/execution/files.json", import.meta.url), "utf8"));
const kinds = Object.values(written).filter((as) => as !== written.from_base64);

function whole(writer, chunks) {
  const pieces = [...chunks.map((chunk) => writer.push(chunk)), writer.end()];
  return { text: Buffer.concat(pieces.map((piece) => piece.text)).toString(), wire: Buffer.concat(pieces.map((piece) => piece.wire)).toString() };
}

const cases = [
  ["one mark, twice", "id=<A>; again=<A>", { "<A>": "11111111-2222" }, "id=11111111-2222; again=11111111-2222"],
  ["a mark that begins another takes the longer one", "ID and ID2 and ID", { ID: "x", ID2: "yy" }, "x and yy and x"],
  ["a value that holds a mark is not filled again", "<A><B>", { "<A>": "<B>", "<B>": "b" }, "<B>b"],
  ["characters of several bytes", "é<Ä>ü🧮", { "<Ä>": "\"ß\n\"" }, "é\"ß\n\"ü🧮"],
  ["marks at both ends", "<A>-<A>", { "<A>": "" }, "-"],
  ["a mark cut short at the end stays", "<A> <A", { "<A>": "a" }, "a <A"],
];

for (const [name, source, fill, expected] of cases) {
  test(`texts of a file are replaced wherever its pieces end, in every way a file is written: ${name}`, () => {
    const bytes = Buffer.from(source);
    for (const as of kinds) {
      const plain = whole(contentWriter(as), [Buffer.from(expected)]);
      for (let size = 1; size <= bytes.length; size += 1) {
        const chunks = Array.from({ length: Math.ceil(bytes.length / size) }, (_, index) => bytes.subarray(index * size, (index + 1) * size));
        const writer = fillingWriter(as, fill);
        assert.deepEqual(whole(writer, chunks), plain, `${as}, ${size} bytes at a time`);
        assert.deepEqual(writer.absent(), []);
      }
    }
  });
}

test("a text the file does not hold is named", () => {
  const writer = fillingWriter(written.plain_text, { "<A>": "a", "<B>": "b" });
  assert.equal(whole(writer, [Buffer.from("only <A>")]).text, "only a");
  assert.deepEqual(writer.absent(), ["<B>"]);
});
