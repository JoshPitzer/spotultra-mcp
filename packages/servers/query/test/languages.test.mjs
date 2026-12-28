import assert from "node:assert/strict";
import test from "node:test";
import { loadLanguages } from "../dist/src/languages/load.js";
import { fill } from "../dist/src/languages/fill.js";
import { routeFor } from "../dist/src/languages/route.js";
import { errors, tool } from "./support/config.mjs";
import { bindings, corpus } from "./support/corpus.mjs";

const file = "servers/microsoft/query-languages.json";
const offered = tool.input_schema.properties.language.enum;
const changed = (change) => {
  const document = structuredClone(bindings);
  change(document.languages, document);
  return { ...corpus.catalog, readText: async (path, limit) => path === file ? JSON.stringify(document) : corpus.catalog.readText(path, limit) };
};
const invalid = { code: errors.languages_invalid.code };

test("the corpus and the tool offer the same languages, and a difference on either side is refused", async () => {
  const languages = await loadLanguages(corpus.catalog, offered);
  assert.deepEqual([...languages.keys()].sort(), [...offered].sort());
  await assert.rejects(loadLanguages(corpus.catalog, offered.slice(1)), invalid);
  await assert.rejects(loadLanguages(corpus.catalog, [...offered, "other"]), invalid);
  await assert.rejects(loadLanguages(changed((entries) => { delete entries.sql; }), offered), invalid);
});

test("bindings that this build could not follow are refused at start", async () => {
  for (const [label, change] of Object.entries({
    "unknown operation": ({ kql }) => { kql.routes[1].operation = "kusto/999999"; },
    "missing input": ({ kql }) => { delete kql.routes[1].input["body:csl"]; },
    "unknown input": ({ kql }) => { kql.routes[1].input["body:other"] = "x"; },
    "input the server owns": ({ kql }) => { kql.routes[1].input["header:x-ms-readonly"] = "false"; },
    "unknown reference": ({ sql }) => { sql.routes[0].input.query = { from: "statement" }; },
    "lookup value before the lookup": ({ kql }) => { kql.lookup.input["path:workspaceId"] = { from: "address" }; },
    "last route with a condition": ({ kql }) => { kql.routes.pop(); },
    "tool and operation": ({ kql, sql }) => { sql.routes[0].operation = kql.routes[0].operation; },
    "undetermined effect without rejection codes": ({ sql }) => { delete sql.routes[0].tool.rejection; },
    "unknown effect": ({ sql }) => { sql.routes[0].tool.effect = "none"; },
    "unknown format": ({ sql }) => { sql.routes[0].result.format = "xml"; },
    "unknown document": (_languages, document) => { document.document = "other"; },
    "unknown member of the document": (_languages, document) => { document.other = {}; },
    "unknown member of a language": ({ kql }) => { kql.other = {}; },
    "unknown member of a lookup": ({ kql }) => { kql.lookup.other = {}; },
    "renamed condition of a route": ({ kql }) => { kql.routes[0].if = kql.routes[0].when; delete kql.routes[0].when; },
    "renamed row limit of a route": ({ dax }) => { dax.routes[0].max_rows = dax.routes[0].row_limit; delete dax.routes[0].row_limit; },
    "unknown member of a tool": ({ sql }) => { sql.routes[0].tool.other = "x"; },
    "unknown member of a rejection": ({ sql }) => { sql.routes[0].tool.rejection.other = "x"; },
    "unknown member of a remedy": ({ sql }) => { sql.routes[0].remedies[0].other = "x"; },
    "remedy without a reason": ({ sql }) => { delete sql.routes[0].remedies[0].reason; },
    "remedy through an unknown operation": ({ sql }) => { sql.routes[0].remedies[0].operation = "fabric/999999"; },
    "unknown member of a pattern": ({ kql }) => { kql.routes[0].when.other = "x"; },
    "renamed optional member of a tables format": ({ kql }) => { kql.routes[1].result.exceptions = kql.routes[1].result.errors; delete kql.routes[1].result.errors; },
    "unknown member of a csv format": ({ sql }) => { sql.routes[0].result.other = "x"; },
    "unknown member of a records format": ({ dax }) => { dax.routes[1].result.other = "x"; },
    "unknown member of the contents": ({ kql }) => { kql.routes[1].result.contents.other = "x"; },
    "broken pattern": ({ kql }) => { kql.routes[0].when.source = "("; },
  })) await assert.rejects(loadLanguages(changed(change), offered), invalid, label);
  await assert.rejects(loadLanguages({ ...corpus.catalog, readText: async () => { throw new Error("absent"); } }, offered), invalid);
});

test("a text whose first character is a dot is a management command; every other text, a comment before a dot included, is a query", async () => {
  const kql = (await loadLanguages(corpus.catalog, offered)).get("kql");
  const route = (query) => routeFor(kql, query).operation.id;
  for (const query of [".show tables", "\n  .show tables"]) assert.equal(route(query), "kusto/2", query);
  for (const query of ["print now()", "T | where x == '.show'", "// .show tables\nT", "// only a comment", "// note\n.show tables"]) assert.equal(route(query), "kusto/1", query);
});

test("a DAX query with several EVALUATEs, or an INFO function that is not a view, goes to the hosted tool; every other one goes to the REST operation", async () => {
  const dax = (await loadLanguages(corpus.catalog, offered)).get("dax");
  const route = (query) => routeFor(dax, query).operation?.id ?? routeFor(dax, query).tool.name;
  for (const query of ["EVALUATE A EVALUATE B", "evaluate {1}\nEvaluate{2}", "EVALUATE INFO.TABLES()", "EVALUATE info.calcdependency()", "EVALUATE UNION(INFO.VIEW.TABLES(), INFO.COLUMNS())"]) assert.equal(route(query), "ExecuteQuery", query);
  for (const query of ["EVALUATE Sales", "DEFINE MEASURE T[m] = 1\nEVALUATE {[m]}", "EVALUATE INFO.VIEW.TABLES()", "EVALUATE Info.View.Columns()", "EVALUATE Evaluated", "EVALUATE MYINFO.TABLES"]) assert.equal(route(query), "power-bi/177", query);
});

test("references are replaced at any depth and the rest stays as written", () => {
  assert.deepEqual(fill({ a: { from: "query" }, b: [{ from: "query" }, 5], c: { from: "query", more: true } }, { query: "text" }), { a: "text", b: ["text", 5], c: { from: "query", more: true } });
});
