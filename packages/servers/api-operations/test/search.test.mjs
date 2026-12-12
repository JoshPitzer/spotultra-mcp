import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createCatalogSearch } from "@spotultra/server-core";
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

test("a path filter compares everything but the parameter names, so {} and any name inside braces find the same endpoint", async () => {
  const byPath = async (path) => (await small("", 0, undefined, { path })).items.map((item) => item.id);
  assert.deepEqual(await byPath("/v1/semanticModels/{}/refresh"), ["fabric/3"]);
  assert.deepEqual(await byPath("/v1/semanticModels/{semanticModelId}/refresh"), ["fabric/3"]);
  assert.deepEqual(await byPath("/v1/semanticModels/refresh"), []);
  assert.deepEqual(await byPath("/v1/semanticmodels/{}/REFRESH"), ["fabric/3"]);
  assert.deepEqual(await byPath("/v1/capacities"), ["fabric/4"]);
});

test("provider, domain and area ignore case, spaces and separators; effect, method and path ignore case", async () => {
  const named = createCatalogSearch([
    { ...entry("power-bi/1", "Datasets_Refresh", "Refreshes a dataset.", "/v1.0/myorg/datasets/{datasetId}/refreshes"), provider: "power-bi", domain: "semantic-models", area: "dataset-refresh" },
    entry("fabric/1", "Links_RemoveAll", "Removes every sharing link of the items.", "/v1/links/removeAll"),
  ]);
  const found = async (filters) => (await named("", 0, undefined, filters)).items.map((item) => item.id);
  for (const provider of ["power-bi", "Power-BI", "POWER-BI", "powerbi", "power bi", "Power_BI"]) assert.deepEqual(await found({ provider }), ["power-bi/1"], provider);
  for (const domain of ["Semantic Models", "semanticmodels", "SEMANTIC_MODELS"]) assert.deepEqual(await found({ domain }), ["power-bi/1"], domain);
  assert.deepEqual(await found({ area: "Dataset Refresh" }), ["power-bi/1"]);
  assert.deepEqual(await found({ effect: "Write" }), ["power-bi/1", "fabric/1"]);
  assert.deepEqual(await found({ effect: "READ" }), []);
  assert.deepEqual(await found({ method: "post", path: "/V1/Links/RemoveAll" }), ["fabric/1"]);
  assert.deepEqual(await found({ provider: "power" }), []);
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

const typed = createCatalogSearch([
  entry("fabric/11", "Notebooks_DeleteNotebook", "Deletes the notebook.", "/v1/workspaces/{workspaceId}/notebooks/{notebookId}"),
  entry("fabric/12", "Items_DeleteItem", "Deletes the item.", "/v1/workspaces/{workspaceId}/items/{itemId}"),
  entry("fabric/13", "Items_ListItems", "Lists the items; a deleted item is not listed.", "/v1/workspaces/{workspaceId}/items"),
  entry("fabric/14", "SemanticModels_Refresh", "Refreshes a semantic model.", "/v1/semanticModels/{id}/refresh"),
  entry("fabric/15", "RoleAssignments_Add", "Adds a user to the workspace.", "/v1/workspaces/{workspaceId}/roleAssignments"),
].map((item, index) => ({ ...item, action: ["delete", "delete", "list", "refresh", "add"][index], capability: `d/a/${["delete", "delete", "list", "refresh", "add"][index]}` })), () => [{ name: "dataset", value: "SemanticModel" }, { name: "people", value: "User" }, { name: "person", value: "User" }]);

test("a word no operation holds is never searched as another word: it is named, the nearest word of the catalogue is offered as a suggestion marked as one, and the results come from the query's other words", async () => {
  const misspelt = await typed("refesh semantic models");
  assert.deepEqual(misspelt.words_in_no_operation, ["refesh"]);
  assert.deepEqual(misspelt.suggested_words.map((entry) => [entry.word, entry.suggestion]), [["refesh", "refresh"]]);
  assert.match(misspelt.suggested_words[0].says, /^This is only a suggestion: .* It was not searched; the results come from the query's other words\./u);
  assert.equal(misspelt.words_replaced, undefined);
  assert.equal(misspelt.holding_every_word, 0);
  const others = await typed("semantic models");
  assert.deepEqual(misspelt.items.map((item) => item.id), others.items.map((item) => item.id));
  const followed = await typed("refresh semantic models");
  assert.equal(followed.items[0].id, "fabric/14");
  assert.equal(followed.holding_every_word, 1);
  const lost = await typed("delete item zzyzxq");
  assert.deepEqual(lost.words_in_no_operation, ["zzyzxq"]);
  assert.equal(lost.suggested_words, undefined);
  assert.equal(lost.holding_every_word, 0);
  assert.equal(lost.items[0].id, "fabric/12");
});

test("the operation whose action is the query's verb ranks above one that only mentions the word, and a general operation above its per-type variant when the query names no type", async () => {
  assert.deepEqual((await typed("delete item")).items.slice(0, 2).map((item) => item.id), ["fabric/12", "fabric/13"]);
  assert.equal((await typed("delete")).items[0].id, "fabric/12");
  assert.equal((await typed("delete notebook")).items[0].id, "fabric/11");
});

test("a name the corpus gives a value is searched as that value's words, and the value's words as the name", async () => {
  assert.equal((await typed("refresh dataset")).items[0].id, "fabric/14");
  assert.equal((await typed("refresh dataset")).holding_every_word, 1);
  assert.equal((await typed("adding people to workspaces")).items[0].id, "fabric/15");
  assert.equal((await typed("add a person to the workspace")).items[0].id, "fabric/15");
});

const acting = (item, action, effect) => ({ ...item, action, capability: `d/a/${action}`, effect, method: effect === "read" ? "GET" : "POST" });
const intents = createCatalogSearch([
  acting(entry("fabric/21", "Tables_LoadTable", "Loads a file into a table of a schema.", "/v1/lakehouses/{id}/tables/{name}/load"), "load-table-schema", "write"),
  acting(entry("fabric/22", "Tables_ListSchemaTables", "Lists the tables of a schema.", "/v1/lakehouses/{id}/schemas/{name}/tables"), "list", "read"),
  acting(entry("fabric/23", "Tables_ArchiveSchemaTables", "Archives the gold tables of a schema.", "/v1/lakehouses/{id}/schemas/{name}/archive"), "archive", "write"),
  acting(entry("fabric/24", "Tables_QueryTable", "Reads rows; nothing is changed.", "/v1/lakehouses/{id}/tables/{name}/query"), "query", "read"),
]);
const intentIds = async (query) => (await intents(query)).items.map((item) => item.id);

test("a query that asks for no change finds the operation that only reads before one that changes something and scores a little higher, and a query with a change word keeps the order of the scores", async () => {
  for (const query of ["tables of a schema", "list the tables of a schema", "which tables are in a schema", "schema tables"]) assert.deepEqual((await intentIds(query)).slice(0, 2), ["fabric/22", "fabric/21"], query);
  for (const query of ["load tables of a schema", "loading a table of a schema", "create tables of a schema", "list the tables of a schema then load one"]) assert.equal((await intentIds(query))[0], "fabric/21", query);
});

test("an operation that changes something and alone holds every word stays first, whatever the query asks", async () => {
  const found = await intents("gold tables of a schema");
  assert.equal(found.holding_every_word, 1);
  assert.equal(found.items[0].id, "fabric/23");
});

test("across the real corpus, a request to see tables or schemas is not answered first with an operation that changes something, and a request to load, create or delete still is", async () => {
  const first = async (query) => (await operationHandlers.operation_search(api, { query })).items[0];
  for (const query of ["tables in schema gold of lakehouse Sales", "every table in every schema of lakehouse Sales", "schemas of a lakehouse", "show the tables under the bronze schema in my lakehouse", "full table inventory of a schema-enabled lakehouse"]) assert.equal((await first(query)).effect, "read", query);
  for (const [query, id] of [["load a csv file into a lakehouse table", "fabric/424"], ["load data into a table in a schema", "fabric/424"], ["list the tables then load one", "fabric/424"], ["create a lakehouse", "fabric/411"], ["delete a lakehouse", "fabric/412"]]) assert.equal((await first(query)).id, id, query);
});

const read = (item) => ({ ...item, method: "GET", effect: "read", provider: "power-bi", plane: "PowerBI", host: "api.powerbi.com" });
const twinned = createCatalogSearch([
  read(entry("power-bi/1", "Reports_GetDatasources", "Returns the data sources of a paginated report in My workspace.", "/v1.0/myorg/reports/{reportId}/datasources", ["sources behind my own report"])),
  read(entry("power-bi/2", "Reports_GetDatasourcesInGroup", "Returns the data sources of a paginated report in a workspace.", "/v1.0/myorg/groups/{groupId}/reports/{reportId}/datasources")),
  read(entry("power-bi/3", "Datasets_GetDatasetsAsAdmin", "Returns the datasets of the organization.", "/v1.0/myorg/admin/datasets")),
  read(entry("power-bi/4", "Datasets_GetDatasetsInGroupAsAdmin", "Returns the datasets of a workspace.", "/v1.0/myorg/admin/groups/{groupId}/datasets")),
  read(entry("power-bi/5", "Dashboards_GetDashboards", "Returns the dashboards of My workspace.", "/v1.0/myorg/dashboards")),
  { ...read(entry("power-bi/6", "Dashboards_GetDashboardsInGroup", "Returns the dashboards of a workspace.", "/v1.0/myorg/groups/{groupId}/dashboards")), method: "POST" },
]);
const twinIds = async (query) => (await twinned(query)).items.map((item) => item.id);

test("of an operation and its workspace-scoped twin, found by the same method and the same path but for the workspace segment, the workspace one comes first unless the query says My workspace", async () => {
  assert.deepEqual((await twinIds("data sources of a paginated report")).slice(0, 2), ["power-bi/2", "power-bi/1"]);
  assert.deepEqual((await twinIds("sources behind this report")).slice(0, 2), ["power-bi/2", "power-bi/1"]);
  assert.deepEqual((await twinIds("data sources of a paginated report in my workspace")).slice(0, 2), ["power-bi/1", "power-bi/2"]);
  assert.deepEqual((await twinIds("data sources of my paginated report")).slice(0, 2), ["power-bi/2", "power-bi/1"]);
});

test("each phrase that names the My workspace scope puts the My workspace twin first, in any casing or hyphenation, and the words my, personal or own without the workspace do not", async () => {
  const own = ["power-bi/1", "power-bi/2"];
  const scoped = ["power-bi/2", "power-bi/1"];
  for (const phrase of ["my workspace", "My Workspace", "MY-WORKSPACE", "my-workspace", "my  workspace", "MyWorkspace", "myworkspace", "my workspaces", "personal workspace", "Personal Workspace", "personal-workspace", "PersonalWorkspace", "personalworkspace", "my personal workspace"]) {
    assert.deepEqual((await twinIds(`data sources of a paginated report in ${phrase}`)).slice(0, 2), own, phrase);
    assert.deepEqual((await twinIds(`${phrase} paginated report data sources`)).slice(0, 2), own, phrase);
  }
  for (const query of ["data sources of a paginated report", "data sources of a personal paginated report", "data sources of a paginated report I own", "data sources of my own paginated report", "data sources of a paginated report in a workspace", "data sources of a paginated report in the Finance workspace",
    "data sources of my paginated report in the Finance workspace", "which of my paginated report data sources are in the Finance workspace", "data sources of a paginated report in a workspace of my team",
    "data sources of a paginated report in workspace My Team", "data sources of a paginated report in the workspace named Personal Finance", "data sources of a personal paginated report in the Finance workspace",
    "data sources of a paginated report in the workspace my colleague owns", "my data sources of a paginated report in a personal sales workspace", "data sources of a paginated report in my team workspace"]) {
    assert.deepEqual((await twinIds(query)).slice(0, 2), scoped, query);
  }
});

test("operations that only resemble twins keep their order: another prefix before the workspace segment, and another method", async () => {
  assert.deepEqual(await twinIds("datasets"), ["power-bi/3", "power-bi/4"]);
  assert.deepEqual(await twinIds("dashboards"), ["power-bi/5", "power-bi/6"]);
});

test("across the real corpus, a paginated report's data sources are found at the workspace operation first, and at the My workspace one when the query says so", async () => {
  const first = async (query) => (await operationHandlers.operation_search(api, { query })).items[0].id;
  assert.equal(await first("Which data sources does this paginated report use?"), "power-bi/211");
  assert.equal(await first("Which data sources does this paginated report in my workspace use?"), "power-bi/283");
  assert.equal(await first("refresh a dataset now"), "power-bi/184");
  assert.equal(await first("refresh a dataset in my workspace now"), "power-bi/111");
  assert.equal(await first("Which data sources does this paginated report in my personal workspace use?"), "power-bi/283");
  assert.equal(await first("refresh a dataset in the personal workspace now"), "power-bi/111");
  assert.equal(await first("refresh my dataset now"), "power-bi/184");
  assert.equal(await first("refresh my dataset in the Finance workspace"), "power-bi/184");
  assert.equal(await first("rebind my report to a dataset in the Finance workspace"), "power-bi/209");
  assert.equal(await first("list dashboards in the workspace named Personal Finance"), "power-bi/140");
  assert.equal(await first("which data sources does my paginated report in the Finance workspace use"), "power-bi/211");
  const listed = (await operationHandlers.operation_search(api, { query: "list my reports in the Sales workspace" })).items.map((item) => item.id);
  assert.ok(listed.indexOf("power-bi/198") < listed.indexOf("power-bi/273"), listed.join(" "));
  const fused = (await operationHandlers.operation_search(api, { query: "list reports in myworkspace" })).items.map((item) => item.id);
  assert.ok(fused.includes("power-bi/273") && fused.indexOf("power-bi/273") < fused.indexOf("power-bi/198"), fused.join(" "));
});

test("when no operation holds every word the reply names the word held by the fewest of the operations shown", async () => {
  const found = await typed("delete workspace notebook item");
  assert.equal(found.holding_every_word, 0);
  assert.equal(typeof found.least_held_word.word, "string");
  assert.ok(found.least_held_word.held_by < found.least_held_word.of);
  assert.equal((await typed("delete item")).least_held_word, undefined);
});

test("across the real corpus, the cards' use-case titles, which the search does not index, find their operation on the first page two times in three, and none finds nothing", async (t) => {
  const { useCases } = await import("./support/use-cases.mjs");
  const cases = useCases();
  const counts = { cases: cases.length, first_page: 0, top_five: 0, first: 0, empty: 0 };
  for (const entry of cases) {
    const found = await operationHandlers.operation_search(api, { query: entry.query });
    const at = found.items.findIndex((item) => item.id === entry.id);
    if (at >= 0) counts.first_page += 1;
    if (at >= 0 && at < 5) counts.top_five += 1;
    if (at === 0) counts.first += 1;
    if (found.total === 0) counts.empty += 1;
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.cases >= 3000, String(counts.cases));
  assert.equal(counts.empty, 0);
  assert.ok(counts.first_page / counts.cases >= 0.63, JSON.stringify(counts));
  assert.ok(counts.top_five / counts.cases >= 0.55, JSON.stringify(counts));
});

test("across the real corpus, a query with one letter dropped from its longest word is never searched with another word: the word is named, the suggestion is the word that was meant nine times in ten, and searching again with the suggestion finds the operation nine times in ten", async (t) => {
  const counts = { asked: 0, named: 0, suggested: 0, right: 0, found_without: 0, found_with: 0 };
  for (const [id, queries] of Object.entries(table)) {
    for (const query of queries) {
      const parts = query.split(" ");
      const longest = parts.reduce((best, word) => word.length > best.length ? word : best, "");
      if (longest.length < 7) continue;
      const cut = longest.slice(0, 3) + longest.slice(4);
      const reply = await operationHandlers.operation_search(api, { query: parts.map((word) => word === longest ? cut : word).join(" ") });
      counts.asked += 1;
      assert.equal(reply.words_replaced, undefined, query);
      if (reply.items.some((item) => item.id === id)) counts.found_without += 1;
      if (!(reply.words_in_no_operation ?? []).includes(cut)) continue;
      counts.named += 1;
      const offered = (reply.suggested_words ?? []).find((entry) => entry.word === cut);
      if (offered === undefined) continue;
      counts.suggested += 1;
      const again = await operationHandlers.operation_search(api, { query: parts.map((word) => word === longest ? offered.suggestion : word).join(" ") });
      const meant = await operationHandlers.operation_search(api, { query });
      if (again.items[0]?.id === meant.items[0]?.id) counts.right += 1;
      if (again.items.some((item) => item.id === id)) counts.found_with += 1;
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.asked >= 80 && counts.found_without / counts.asked >= 0.95 && counts.named / counts.asked >= 0.85, JSON.stringify(counts));
  assert.ok(counts.suggested / counts.named >= 0.95 && counts.right / counts.suggested >= 0.95 && counts.found_with / counts.suggested >= 0.95, JSON.stringify(counts));
});

test("across the real corpus, a word of the query that the catalogue does not hold is reported and never turned into a catalogue word, whatever word it is near", async () => {
  for (const [query, word] of [["budget reports", "budget"], ["invoice datasets", "invoice"], ["customers workspace", "customers"]]) {
    const reply = await operationHandlers.operation_search(api, { query });
    assert.equal(reply.words_replaced, undefined, query);
    if (!(reply.words_in_no_operation ?? []).includes(word)) continue;
    const without = await operationHandlers.operation_search(api, { query: query.split(" ").filter((part) => part !== word).join(" ") });
    assert.deepEqual(reply.items.map((item) => item.id), without.items.map((item) => item.id), `${query}: the results come from the other words`);
    for (const entry of reply.suggested_words ?? []) assert.match(entry.says, /^This is only a suggestion/u);
  }
});

test("across the real corpus, every name the corpus gives a value finds what the value's own words find", async () => {
  const names = new Map();
  for (const id of liveOperations) {
    const document = JSON.parse(readFileSync(path.join(corpusRoot, id, "operation-contract", "operation-contract-value-source.json"), "utf8"));
    const maps = [...document.members.map((member) => member.meanings), ...(document.lists ?? []).flatMap((list) => list.conditions.map((condition) => condition.meanings))];
    for (const map of maps) for (const [value, list] of Object.entries(map ?? {})) if (/\p{L}/u.test(value)) for (const name of list) names.set(`${value}/${name}`, { value, name });
  }
  const perValue = new Map();
  for (const { value, name } of names.values()) perValue.set(value, [...perValue.get(value) ?? [], name]);
  let checked = 0;
  for (const [value, list] of perValue) {
    if (list.length !== 1) continue;
    const byValue = await operationHandlers.operation_search(api, { query: value.replace(/([a-z0-9])([A-Z])/gu, "$1 $2") });
    if (byValue.holding_every_word === 0) continue;
    const byName = await operationHandlers.operation_search(api, { query: list[0] });
    assert.ok(byName.holding_every_word >= byValue.holding_every_word, `${list[0]} (${byName.holding_every_word}) finds what ${value} (${byValue.holding_every_word}) finds`);
    checked += 1;
  }
  assert.ok(checked >= 15, `${checked} of ${perValue.size} values with one name`);
  const count = async (query) => (await operationHandlers.operation_search(api, { query })).holding_every_word;
  assert.ok(await count("user") >= await count("people") && await count("people") > 100 && await count("person") > 100, "people and person find the operations about users");
  assert.equal(await count("dataset"), await count("semantic model"));
});

test("real-corpus structured searches separate command endpoints and child resources from their parents", async () => {
  for (const [action,resource,scope,expected,other] of [
    ["list","workspaces","tenant","fabric/105","fabric/109"],
    ["list","connections","tenant","fabric/745","fabric/747"],
    ["list","reports","workspace","power-bi/198","power-bi/206"],
    ["create","shortcut","workspace","fabric/378","fabric/522"],
    ["refresh","semantic model","workspace","power-bi/184","power-bi/185"],
  ]) {
    const result = await api.catalog.search({action,resource,scope});
    const ids = result.items.map(item=>item.id);
    assert.ok(ids.includes(expected), expected);
    assert.ok(!ids.includes(other) || ids.indexOf(expected)<ids.indexOf(other), other);
  }
});
