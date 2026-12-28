import assert from "node:assert/strict";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ApiOperationsError, interleave } from "@spotultra/server-core";
import { errors, ids } from "./support/config.mjs";
import { bindings, corpus } from "./support/corpus.mjs";
import { address, csv, database, harness, lost, texts } from "./support/harness.mjs";
import { kustoReply, kustoTable } from "./support/kusto.mjs";

const failure = (promise) => promise.then((reply) => assert.fail(JSON.stringify(reply)), (error) => error);
const facts = (error) => [error.code, typeof error.beside?.retry_confirmation, typeof error.beside?.retry_question];
const plain = [undefined, undefined].map((value) => typeof value);
const asked = ["string", "string"];
const kustoError = (status, cause = "Syntax error: Missing expression") => Response.json({ error: { code: "General_BadRequest", message: "Request is invalid and cannot be executed.", "@message": cause } }, { status });

test("SQL goes to the tool the corpus names, filled from the request", async (t) => {
  const { run, calls, requests } = await harness(t, { answer: () => csv("n\n1\n") });
  const { result, ...reply } = await run("sql", "SELECT 1 AS n");
  assert.deepEqual(reply, { columns: ["n"], rows: [["1"]], total: 1 });
  assert.deepEqual(calls, [{ server: "microsoft/warehouse", tool: "execute_query", arguments: { workspaceId: ids.workspace, itemId: ids.resource, query: "SELECT 1 AS n" } }]);
  assert.deepEqual(requests, []);
});

test("DAX that needs the hosted tool goes to it with the corpus's row limit", async (t) => {
  const { run, calls } = await harness(t, { answer: () => texts({ executionResult: { tables: [{ columns: [{ name: "a", type: "Int64" }], rows: [[1]] }] } }) });
  assert.deepEqual((await run("dax", "EVALUATE INFO.TABLES()")).rows, [[1]]);
  assert.deepEqual(calls[0].arguments, { artifactId: ids.resource, daxQueries: ["EVALUATE INFO.TABLES()"], maxRows: 1000 });
});

const executeQueries = `https://api.powerbi.com/v1.0/myorg/groups/${ids.workspace}/datasets/${ids.resource}/executeQueries`;
const json = (text, status = 200) => new Response(text, { status, headers: { "content-type": "application/json" } });

test("other DAX goes to the REST operation for the workspace's model, asking for nulls, and its values stay exact", async (t) => {
  const { run, calls, requests, acquired } = await harness(t, { respond: () => json('{"results":[{"tables":[{"rows":[{"DimDate[Year]":9007199254740993,"[n]":null},{"DimDate[Year]":1,"[n]":true}]}]}]}') });
  const { result, ...reply } = await run("dax", "EVALUATE T");
  assert.deepEqual(reply, { columns: ["DimDate[Year]", "[n]"], rows: [["9007199254740993", null], [1, true]], total: 2 });
  assert.deepEqual(calls, []);
  assert.deepEqual(requests.map(({ method, url, body }) => [method, url, body]), [["POST", executeQueries, { queries: [{ query: "EVALUATE T" }], serializerSettings: { includeNulls: true } }]]);
  assert.deepEqual(acquired, ["powerbi"]);
});

test("a REST DAX result Microsoft cut at its limit keeps its rows and says so", async (t) => {
  const count = 100000;
  const { run, read } = await harness(t, { respond: () => json(JSON.stringify({ results: [{ tables: [{ rows: Array.from({ length: count }, (_, index) => ({ "[n]": index })) }], error: { code: "DaxRowCountNotSupported", message: "More than 100000 rows." } }] })) });
  const reply = await run("dax", "EVALUATE T");
  assert.deepEqual([reply.total, reply.may_be_cut, reply.rows.length], [count, true, 100]);
  assert.deepEqual((await read(reply.result, { offset: count - 1 })).rows, [[count - 1]]);
});

test("a REST DAX failure gives Microsoft's sentence and no rows, inside an error answer and inside a success", async (t) => {
  const cause = { code: "DatasetExecuteQueriesError", "pbi.error": { code: "DatasetExecuteQueriesError", parameters: {}, details: [{ code: "AnalysisServicesErrorCode", detail: { type: 1, value: "3241803789" } }, { code: "DetailsMessage", detail: { type: 1, value: "Query (1, 18) The value for '<oii>NoSuch</oii>' cannot be determined." } }] } };
  let respond;
  const { run } = await harness(t, { respond: () => respond() });
  for (const [answer, code, sentence] of [
    [() => json(JSON.stringify({ error: cause }), 400), "DatasetExecuteQueriesError", "Query (1, 18) The value for 'NoSuch' cannot be determined."],
    [() => json(JSON.stringify({ results: [{ error: cause }] })), "DatasetExecuteQueriesError", "Query (1, 18) The value for 'NoSuch' cannot be determined."],
    [() => json(JSON.stringify({ results: [{ tables: [{ rows: [{ "[a]": 1 }] }], error: { code: "DaxResultsetCountNotSupported", message: "Only 1 result set is supported." } }] })), "DaxResultsetCountNotSupported", "Only 1 result set is supported."],
  ]) {
    respond = answer;
    const error = await failure(run("dax", "EVALUATE T"));
    assert.deepEqual(facts(error), [errors.rejected.code, ...plain]);
    assert.ok(error.message.endsWith(`: ${sentence}`), error.message);
    assert.equal(error.details.error_code, code);
  }
});

test("KQL looks up the database's address and name, then queries that address with a Kusto token", async (t) => {
  const { run, calls, requests, acquired, home } = await harness(t, { respond: () => Response.json(kustoReply(kustoTable(["x"], ["long"], [[1]]))) });
  const { result, ...reply } = await run("kql", "print x=1");
  assert.deepEqual(reply, { columns: ["x"], types: ["long"], rows: [[1]], total: 1 });
  assert.deepEqual(calls, []);
  assert.deepEqual(requests.map(({ method, url }) => [method, url]), [["GET", `https://api.fabric.microsoft.com/v1/workspaces/${ids.workspace}/kqlDatabases/${ids.resource}`], ["POST", `${address}/v1/rest/query`]]);
  assert.deepEqual(requests[1].body, { db: database.displayName, csl: "print x=1" });
  assert.equal(requests[1].headers.get("x-ms-readonly"), "true");
  assert.equal(requests[1].headers.get("accept"), "application/json");
  assert.deepEqual(acquired, ["fabric", "kusto"]);
  assert.deepEqual(await readdir(join(home, "query/_raw")), []);
});

test("an integer a number cannot hold exactly stays exact, as text, in the reply, the saved file and a filter", async (t) => {
  const exact = ["9007199254740991", "-9007199254740991", "0", "-5"];
  const beyond = ["9007199254740992", "9007199254740993", "-9007199254740992", "-9007199254740993", "9223372036854775807", "-9223372036854775808"];
  const others = ["1.5", "1e20", "-9007199254740993.0"];
  const cells = [...exact.map((cell) => [cell, Number(cell)]), ...beyond.map((cell) => [cell, cell]), ...others.map((cell) => [cell, Number(cell)])];
  const rows = `[${cells.map(([cell]) => `[${cell}]`).join()}]`;
  const kusto = JSON.stringify(kustoReply(kustoTable(["x"], ["long"], "ROWS"))).replace('"ROWS"', rows);
  const dax = `{"executionResult":{"tables":[{"columns":[{"name":"x","type":"Int64"}],"rows":${rows}}]}}`;
  const { run, read, home } = await harness(t, { answer: () => texts(dax), respond: () => new Response(kusto, { headers: { "content-type": "application/json" } }) });
  for (const [language, query] of [["kql", "T"], ["dax", "EVALUATE INFO.TABLES()"]]) {
    const reply = await run(language, query);
    assert.deepEqual(reply.rows, cells.map(([, value]) => [value]), language);
    const saved = JSON.parse(await readFile(join(home, "query", language, "1", "result.json"), "utf8"));
    assert.deepEqual(saved.rows, reply.rows);
    for (const cell of beyond) assert.deepEqual((await read(reply.result, { where: [{ column: "x", equals: cell }] })).rows, [[cell]]);
    assert.deepEqual((await read(reply.result, { where: [{ column: "x", equals: Number.MAX_SAFE_INTEGER }] })).rows, [[Number.MAX_SAFE_INTEGER]]);
  }
});

test("a management command goes to the management address without the read-only header", async (t) => {
  const { run, requests } = await harness(t, { respond: () => Response.json({ Tables: [kustoTable(["TableName"], ["string"], [["T"]])] }) });
  assert.deepEqual((await run("kql", ".show tables")).rows, [["T"]]);
  assert.equal(requests[1].url, `${address}/v1/rest/mgmt`);
  assert.equal(requests[1].headers.has("x-ms-readonly"), false);
});

test("a database that cannot be read, or has no address or a foreign one, stops before any query", async (t) => {
  for (const [item, code] of [
    [() => Response.json({ errorCode: "EntityNotFound", message: "The requested item was not found" }, { status: 404 }), errors.lookup_failed.code],
    [() => Response.json({ ...database, properties: {} }), errors.lookup_incomplete.code],
    [() => Response.json({ ...database, properties: { queryServiceUri: "https://evil.test" } }), errors.not_run.code],
  ]) {
    const { run, requests, acquired } = await harness(t, { item });
    const error = await failure(run("kql", ".drop table T"));
    assert.equal(error.code, code, error.message);
    assert.equal(requests.length, 1);
    assert.deepEqual(acquired, ["fabric"]);
  }
});

test("a rejected SQL statement is an answer: its own code, no confirmation, and it can be sent again", async (t) => {
  let reply;
  const { run, calls } = await harness(t, { answer: () => reply });
  for (reply of [texts("Error -32002: Invalid column name 'x'.", true), lost({ protocol_code: -32002, protocol_message: "Invalid column name 'x'." })]) {
    const error = await failure(run("sql", "INSERT INTO T VALUES (1); SELECT x"));
    assert.deepEqual(facts(error), [errors.rejected.code, ...plain]);
    assert.match(error.message, /several statements, earlier ones may have run.*Invalid column name 'x'\./u);
    assert.ok(error.message.endsWith("Invalid column name 'x'."));
  }
  assert.equal(calls.length, 2);
});

test("an error text the corpus has a remedy for names the operation to run first, and no other error or language does", async (t) => {
  let reply;
  const { run } = await harness(t, { answer: () => reply, respond: () => kustoError(400, text) });
  const [remedy] = bindings.languages.sql.routes[0].remedies;
  const { method, path } = corpus.catalog.entry(remedy.operation);
  const text = "Invalid object name 'dbo.new'.";
  for (reply of [texts(`Error -32002: ${text}`, true), lost({ protocol_code: -32002, protocol_message: text })]) {
    for (const query of ["SELECT * FROM dbo.new", "INSERT INTO T VALUES (1); SELECT * FROM dbo.new"]) {
      const error = await failure(run("sql", query));
      assert.equal(error.code, errors.rejected.code);
      assert.ok(error.message.endsWith(interleave(errors.remedy, [text, remedy.reason, method, path, remedy.operation])), error.message);
    }
  }
  reply = texts("Error -32002: Column 'x' is invalid in the select list.", true);
  assert.equal((await failure(run("sql", "SELECT x, COUNT(*) FROM T"))).message.includes(remedy.operation), false);
  const other = await failure(run("kql", "new"));
  assert.deepEqual([other.message.includes(text), other.message.includes(remedy.operation)], [true, false], other.message);
});

test("an error text settles a SQL statement only with a code known to mean the statement was rejected", async (t) => {
  for (const text of ["Error -32603: Execution Timeout Expired.", "Execution Timeout Expired."]) {
    const { run, calls } = await harness(t, { answer: () => texts(text, true) });
    const error = await failure(run("sql", "DELETE FROM T"));
    assert.deepEqual(facts(error), [errors.outcome_unknown.code, ...asked]);
    assert.ok(error.message.endsWith(text));
    assert.equal((await failure(run("sql", "DELETE FROM T"))).code, errors.earlier_unknown.code);
    assert.equal(calls.length, 1);
  }
});

test("a DAX table of the most rows Microsoft returns may be cut", async (t) => {
  const reply = (count) => texts({ executionResult: { tables: [{ columns: [{ name: "a", type: "Int64" }], rows: Array.from({ length: count }, (_, index) => [index]) }] } });
  let count = 1000;
  const { run } = await harness(t, { answer: () => reply(count) });
  assert.equal((await run("dax", "EVALUATE INFO.TABLES()")).may_be_cut, true);
  count = 999;
  assert.equal("may_be_cut" in await run("dax", "EVALUATE INFO.TABLES()"), false);
});

test("a command answered with a redirect did not run, as the record of writes has it, and may be sent again", async (t) => {
  const { run, requests } = await harness(t, { respond: () => new Response(null, { status: 307, headers: { location: "https://evil.test/" } }) });
  for (const query of [".drop table T", ".drop table T", "T"]) assert.deepEqual(facts(await failure(run("kql", query))), [errors.not_run.code, ...plain], query);
  assert.equal(requests.filter((request) => request.method === "POST").length, 3);
});

test("a refused attempt whose earlier run is still open asks again, for a tool and for an operation", async (t) => {
  let reply = lost();
  let respond = () => { throw new Error("socket closed"); };
  const { run } = await harness(t, { answer: () => reply, respond: () => respond() });
  const first = { sql: await failure(run("sql", "DELETE FROM T")), kql: await failure(run("kql", ".drop table T")) };
  reply = lost({ http_status: 403 });
  respond = () => kustoError(400);
  for (const [language, query] of [["sql", "DELETE FROM T"], ["kql", ".drop table T"]]) {
    assert.deepEqual(facts(await failure(run(language, query, { retry_confirmation: first[language].beside.retry_confirmation }))), [errors.outcome_unknown.code, ...asked], language);
  }
});

test("a missing sign-in names its resource and what to do", async (t) => {
  const { run, requests } = await harness(t, { acquire: async (resource) => {
    if (resource === "kusto") throw new ApiOperationsError("auth_login_required", "Run the sign-in for kusto.");
    return "token";
  } });
  for (const query of ["print 1", ".show tables"]) {
    const error = await failure(run("kql", query));
    assert.equal(error.code, errors.not_run.code);
    assert.ok(error.message.endsWith("Run the sign-in for kusto."));
    assert.deepEqual(error.details, { cause: "delegated_identity_unavailable", resource: "kusto" });
  }
  assert.equal(requests.every((request) => request.method === "GET"), true);
});

test("a journal that cannot be used sends nothing and says why and when to try again", async (t) => {
  const { run, calls, home, cleanup } = await harness(t);
  await mkdir(join(home, "runs/.write-outcomes"), { recursive: true });
  await run("sql", "SELECT 1");
  const database = new DatabaseSync(join(home, "runs/.write-outcomes/attempts.sqlite"));
  cleanup.defer(() => database.close());
  database.exec("BEGIN EXCLUSIVE");
  const error = await failure(run("sql", "SELECT 2"));
  assert.equal(error.code, errors.not_run.code);
  assert.match(error.message, /The local write journal remained busy/u);
  assert.deepEqual([error.details.cause, typeof error.details.retry_after_ms], ["write_journal_busy", "number"]);
  assert.equal(calls.length, 1);
});

test("a journal that cannot record the outcome leaves the result, with the journal's error beside it", async (t) => {
  const made = await harness(t, { answer: () => {
    const database = new DatabaseSync(join(made.home, "runs/.write-outcomes/attempts.sqlite"));
    made.cleanup.defer(() => database.close());
    database.exec("BEGIN EXCLUSIVE");
    return csv("n\n1\n");
  } });
  const reply = await made.run("sql", "DELETE FROM T");
  assert.deepEqual([reply.rows, reply.write_journal_error.code], [[["1"]], "write_journal_busy"]);
});

test("a SQL statement whose reply was lost asks before it is sent again, in this process and the next, and is never resent on its own", async (t) => {
  let reply = lost();
  const first = await harness(t, { answer: () => reply });
  const error = await failure(first.run("sql", "DELETE FROM T"));
  assert.deepEqual(facts(error), [errors.outcome_unknown.code, ...asked]);
  assert.notEqual(errors.outcome_unknown.code, errors.rejected.code);
  assert.equal(first.calls.length, 1);
  reply = csv("n\n1\n");
  assert.deepEqual(facts(await failure(first.run("sql", "DELETE FROM T"))), [errors.earlier_unknown.code, ...asked]);
  await first.capability.close();
  const next = await harness(t, { answer: () => reply, previous: first });
  const again = await failure(next.run("sql", "DELETE FROM T"));
  assert.equal(again.beside.retry_confirmation, error.beside.retry_confirmation);
  assert.equal(next.calls.length, 0);
  assert.equal((await failure(next.run("sql", "DELETE FROM U", { retry_confirmation: "0".repeat(64) }))).code, errors.confirmation_invalid.code);
  assert.deepEqual((await next.run("sql", "DELETE FROM T", { retry_confirmation: again.beside.retry_confirmation })).rows, [["1"]]);
  assert.deepEqual((await next.run("sql", "DELETE FROM T")).rows, [["1"]]);
  assert.equal(next.calls.length, 2);
});

test("only an outcome that settles whether the statement ran is treated as settled", async (t) => {
  let reply;
  const { run } = await harness(t, { answer: () => reply });
  const refused = { state: "failed", sent: false, code: "auth_login_required", message: "Sign in.", details: {} };
  for (reply of [refused, lost({ http_status: 403 }), lost({ http_status: 429 }), { ...lost(), code: "upstream_permission_required" }, lost({ protocol_code: -32602 })]) {
    assert.deepEqual(facts(await failure(run("sql", "DELETE FROM T"))), [errors.not_run.code, ...plain], JSON.stringify(reply));
  }
  let index = 0;
  for (reply of [lost({ http_status: 500 }), lost({ http_status: 408 }), lost({ protocol_code: -32603 }), { ...lost(), details: { upstream_call_completed: true } }]) {
    assert.deepEqual(facts(await failure(run("sql", `DELETE FROM T${index += 1}`))), [errors.outcome_unknown.code, ...asked], JSON.stringify(reply));
  }
});

test("a statement that ran but whose result is unreadable says so, and is not offered again", async (t) => {
  const { run } = await harness(t, { answer: () => csv('n\n"open') });
  assert.deepEqual(facts(await failure(run("sql", "DELETE FROM T"))), [errors.result_unread.code, ...plain]);
});

test("a port that throws leaves a change unknown", async (t) => {
  const { run } = await harness(t, { answer: () => { throw new Error("broken"); } });
  assert.equal((await failure(run("sql", "DELETE FROM T"))).code, errors.outcome_unknown.code);
  assert.equal((await failure(run("sql", "DELETE FROM T"))).code, errors.earlier_unknown.code);
});

test("a DAX query is not recorded: a lost reply can be followed by the same query", async (t) => {
  let reply = lost();
  const { run, calls } = await harness(t, { answer: () => reply });
  assert.deepEqual(facts(await failure(run("dax", "EVALUATE INFO.TABLES()"))), [errors.unanswered.code, ...plain]);
  reply = texts({ executionResult: { tables: [] } });
  assert.deepEqual(await run("dax", "EVALUATE INFO.TABLES()"), { columns: [], rows: [] });
  assert.equal(calls.length, 2);
  assert.equal((await failure(run("dax", "EVALUATE INFO.TABLES()", { retry_confirmation: "0".repeat(64) }))).code, errors.confirmation_invalid.code);
  assert.equal(calls.length, 2);
});

test("a Kusto error reaches the reply with its cause, and a rejected command differs from a lost one", async (t) => {
  let respond = () => kustoError(400);
  const { run, requests } = await harness(t, { respond: () => respond() });
  for (const query of ["print x=", ".drop table T"]) {
    const error = await failure(run("kql", query));
    assert.deepEqual(facts(error), [errors.rejected.code, ...plain]);
    assert.match(error.message, /Syntax error: Missing expression/u);
    assert.doesNotMatch(error.message, /earlier/u);
    assert.equal(error.details.error_code, "General_BadRequest");
  }
  respond = () => { throw new Error("socket closed"); };
  assert.deepEqual(facts(await failure(run("kql", "print x=1"))), [errors.unanswered.code, ...plain]);
  assert.deepEqual(facts(await failure(run("kql", ".drop table T"))), [errors.outcome_unknown.code, ...asked]);
  const sent = requests.filter((request) => request.method === "POST").length;
  assert.deepEqual(facts(await failure(run("kql", ".drop table T"))), [errors.earlier_unknown.code, ...asked]);
  assert.equal(requests.filter((request) => request.method === "POST").length, sent);
  respond = () => kustoError(503);
  assert.deepEqual(facts(await failure(run("kql", ".drop table U"))), [errors.outcome_unknown.code, ...asked]);
  respond = () => new Response("not json", { headers: { "content-type": "application/json" } });
  assert.deepEqual(facts(await failure(run("kql", ".drop table V"))), [errors.result_unread.code, ...plain]);
});

test("a partial failure inside a success is an error without rows", async (t) => {
  const exception = "Query execution has exceeded the allowed limits (80DA0003).\nServer trace";
  const { run } = await harness(t, { respond: () => Response.json({ Exceptions: [exception], Tables: [kustoTable(["x"], ["long"], [[1], { Exceptions: [exception] }])] }) });
  const error = await failure(run("kql", "T"));
  assert.equal(error.code, errors.rejected.code);
  assert.match(error.message, /\(80DA0003\)\.$/u);
});

test("no contract the bindings use overrides the accepted media type, which Kusto's error text depends on", async () => {
  for (const id of ["kusto/1", "kusto/2"]) {
    const contract = JSON.parse(await corpus.catalog.readText(corpus.catalog.entry(id).contract_path, 1048576));
    const headers = contract.header_parameters?.members ?? [];
    assert.equal(headers.some((member) => member.name.toLowerCase() === "accept"), false, id);
  }
});

test("cancelling reaches the port, and closing ends what is under way and leaves its outcome recorded", async (t) => {
  const started = Promise.withResolvers();
  const first = await harness(t, { answer: (_request, signal) => new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve({ ...lost(), code: "upstream_cancelled" }), { once: true });
    started.resolve();
  }) });
  const pending = failure(first.run("sql", "DELETE FROM T"));
  await started.promise;
  assert.equal((await failure(first.run("sql", "DELETE FROM T"))).code, errors.still_running.code);
  await first.capability.close();
  assert.equal((await pending).code, errors.outcome_unknown.code);
  const next = await harness(t, { previous: first });
  assert.equal((await failure(next.run("sql", "DELETE FROM T"))).code, errors.earlier_unknown.code);
});
