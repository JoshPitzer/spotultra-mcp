import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createCatalogSearch } from "../dist/src/catalog/search.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import path from "node:path";
import { corpusRoot, sharedRuntime } from "./support/corpus.mjs";
import { liveOperations } from "./support/generate.mjs";

const api = await sharedRuntime();
const table = JSON.parse(readFileSync(new URL("./support/queries.json", import.meta.url), "utf8"));

const entry = (id, operation, summary, path, terms = []) => ({ id, provider: "fabric", plane: "Fabric", reference_id: id, domain: "d", area: "a", action: "x", capability: "c", operation, method: "POST", path, host: "h", effect: "write", execution_identity: "delegated", contract_path: "", contract_sha256: "", fixed_query: {}, summary, search_terms: terms, documents: {} });

const small = createCatalogSearch([
  entry("fabric/1", "Links_RemoveAll", "Removes every sharing link of the items.", "/v1/links/removeAll"),
  entry("fabric/2", "Items_BulkMoveItems", "Moves several items into a folder.", "/v1/items/bulkMove"),
  entry("fabric/3", "Models_Refresh", "Refreshes a semantic model.", "/v1/semanticModels/{id}/refresh"),
  entry("fabric/4", "Capacities_List", "Lists the capacities.", "/v1/capacities", ["copy nothing"]),
  entry("fabric/5", "Jobs_Stop", "Stopped jobs are cancelled; running ones are stopped.", "/v1/jobs/stop"),
]);

const ids = async (query) => (await small(query)).items.map((item) => item.id);

test("a search word matches whole words only, so move does not find remove", async () => {
  assert.deepEqual(await ids("move"), ["fabric/2"]);
  assert.deepEqual(await ids("remove"), ["fabric/1"]);
  assert.deepEqual(await ids("link"), ["fabric/1"]);
});

test("a word and its simple forms are one word: plural, -ing, -ed, -ies and a doubled consonant, in the query and in the text", async () => {
  for (const word of ["move", "moves", "moving", "moved"]) assert.deepEqual(await ids(word), ["fabric/2"], word);
  for (const word of ["refresh", "refreshes", "refreshing", "refreshed"]) assert.deepEqual(await ids(`${word} semantic models`), ["fabric/3"], word);
  for (const word of ["capacity", "capacities"]) assert.deepEqual(await ids(word), ["fabric/4"], word);
  for (const word of ["copy", "copies", "copied", "copying"]) assert.deepEqual(await ids(word), ["fabric/4"], word);
  for (const word of ["stop", "stops", "stopping", "stopped"]) assert.deepEqual(await ids(word), ["fabric/5"], word);
  for (const word of ["run", "running"]) assert.deepEqual(await ids(word), ["fabric/5"], word);
});

test("the words of a name written together are searched one by one", async () => {
  assert.deepEqual(await ids("bulk move items"), ["fabric/2"]);
  assert.deepEqual(await ids("semantic models refresh"), ["fabric/3"]);
});

test("when no operation holds every word the best partial matches are returned, most words first, and the count of full matches is stated", async () => {
  const partial = await small("moving the reports of a folder");
  assert.equal(partial.holding_every_word, 0);
  assert.equal(partial.items[0].id, "fabric/2");
  const full = await small("moving items into a folder");
  assert.equal(full.holding_every_word, 1);
  assert.equal(full.items[0].id, "fabric/2");
});

test("a word no operation holds does not empty the result and is named; a query of only such words finds nothing", async () => {
  const found = await small("refresh semantic models zzyzx");
  assert.deepEqual(found.words_in_no_operation, ["zzyzx"]);
  assert.equal(found.items[0].id, "fabric/3");
  const none = await small("zzyzx qwfp");
  assert.equal(none.total, 0);
  assert.deepEqual(none.words_in_no_operation, ["zzyzx", "qwfp"]);
  assert.equal((await small("")).total, 5);
});

test("across the real corpus, thirty-six operations are each found on the first page by three phrasings: a verb form, a plural and another word order", async () => {
  const missed = [];
  let asked = 0;
  for (const [id, queries] of Object.entries(table)) {
    assert.ok(liveOperations.includes(id), id);
    assert.equal(queries.length, 3, id);
    for (const query of queries) {
      const found = await operationHandlers.operation_search(api, { query });
      asked += 1;
      if (!found.items.some((item) => item.id === id)) missed.push(`${id}: ${query}`);
    }
  }
  assert.ok(Object.keys(table).length >= 30 && asked >= 90, `${asked} queries`);
  assert.deepEqual(missed, []);
});

test("across the real corpus, the first two search terms of every live operation, each said in plurals and in reverse word order, find it on the first page nine times in ten", async () => {
  const reform = (term) => term.split(" ").map((word) => word.endsWith("s") ? word : `${word}s`).reverse().join(" ");
  const counts = { terms: 0, missed: [] };
  for (const id of liveOperations) {
    const [plane, number] = id.split("/");
    const terms = readFileSync(path.join(corpusRoot, plane, number, "search-terms.md"), "utf8").split("\n").map((line) => /^\d+\. (.+)$/u.exec(line)?.[1]).filter(Boolean);
    for (const term of terms.slice(0, 2)) {
      counts.terms += 1;
      const found = await operationHandlers.operation_search(api, { query: reform(term) });
      if (!found.items.some((item) => item.id === id)) counts.missed.push(`${id}: ${term}`);
    }
  }
  assert.ok(counts.terms >= 2000, `${counts.terms} terms`);
  assert.ok(counts.missed.length * 10 < counts.terms, `${counts.missed.length} of ${counts.terms} reworded terms miss the first page: ${counts.missed.slice(0, 5).join("; ")}`);
});
