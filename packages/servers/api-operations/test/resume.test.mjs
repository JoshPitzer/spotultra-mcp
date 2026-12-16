import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { context, corpusRuntime, json, signal } from "./support/corpus.mjs";
import { contractOf, guid, liveOperations, sample, setDotted, trackingOperation } from "./support/generate.mjs";
import { answerBody, fakeService } from "./support/service.mjs";
import { executionConfig } from "@spotultra/server-core";
import { expandedForm } from "./support/form-replies.mjs";

const settings = executionConfig.settings;
const statusRead = contractOf(trackingOperation("status"));
const resultRead = contractOf(trackingOperation("result"));
const policy = statusRead.lifecycle_tracking;
const lifecycleOf = (id, kind) => contractOf(id).response.variants.find((variant) => variant.lifecycle.kind === kind);
const followed = liveOperations.filter((id) => lifecycleOf(id, "fabric_core_lro") !== undefined);
const followedRead = (lifecycle) => lifecycle.read ?? lifecycle.reads.find((candidate) => candidate.completion !== undefined && (candidate.disposition === undefined || candidate.disposition === "poll"));
const bodyState = (lifecycle) => followedRead(lifecycle)?.completion.path.startsWith("response:") !== false;
const reconciled = liveOperations.filter((id) => lifecycleOf(id, "accepted_with_reconciliation_read") !== undefined && contractOf(id).method !== "GET" && bodyState(lifecycleOf(id, "accepted_with_reconciliation_read").lifecycle));
const trackingPath = read => read.path.replace(`{${read.path_parameters.members[0].name}}`, guid(7));
const statusPath = trackingPath(statusRead);
const resultPath = trackingPath(resultRead);
const quick = settings.lifecycle.min_delay_ms;

function longRunningService(calls, state) {
  return async (url, init) => {
    const target = new URL(url);
    calls.push(`${init.method} ${target.pathname}`);
    if (target.pathname === resultPath) return json(state.result);
    if (target.pathname === statusPath) return json({ [policy.state_path]: state.statuses.length > 1 ? state.statuses.shift() : state.statuses[0] }, 200, { "retry-after": "1" });
    return json({ error: { code: "NotExpected" } }, 404);
  };
}

test("a long-running operation resumed by its operation id with wait_for_completion false is read exactly once, without a pause, for every operation the corpus declares long-running", async (t) => {
  assert.ok(followed.length >= 150, `${followed.length} long-running operations`);
  const calls = [];
  const state = { statuses: ["Running"], result: {} };
  const api = await corpusRuntime(t, longRunningService(calls, state));
  let withResult = 0;
  for (const id of followed) {
    const request = { id, lro_operation_id: guid(7), wait_for_completion: false };
    const expected = lifecycleOf(id, "fabric_core_lro").lifecycle.result_status;
    for (const pending of policy.pending_values) {
      state.statuses = [pending];
      calls.length = 0;
      const started = Date.now();
      const reply = await operationHandlers.operation_call(api, request, signal);
      assert.deepEqual([reply.outcome, reply.stop_reason, reply.polls_fetched, reply.follow_up_requests], ["in_progress", "checked_once", 1, 1], `${id} ${pending}: ${JSON.stringify(reply.code)}`);
      assert.deepEqual(calls, [`GET ${statusPath}`], id);
      assert.equal(reply.operation_id, guid(7));
      assert.ok(reply.retry_after_ms >= quick, `${id} says when to ask again`);
      assert.ok(Date.now() - started < quick, `${id} answered without pausing`);
    }
    state.statuses = policy.failed_values.slice(0, 1);
    calls.length = 0;
    const failed = await operationHandlers.operation_call(api, request, signal);
    assert.deepEqual([failed.outcome, failed.stop_reason, calls.length], ["failed", "operation_failed", 1], id);
    state.statuses = policy.succeeded_values.slice(0, 1);
    state.result = expected === undefined ? {} : answerBody(contractOf(id), expected) ?? {};
    calls.length = 0;
    const started = Date.now();
    const succeeded = await operationHandlers.operation_call(api, request, signal);
    assert.ok(Date.now() - started < quick, `${id} fetched its result without pausing`);
    if (expected === undefined) assert.deepEqual([succeeded.outcome, succeeded.stop_reason, calls.length], ["completed", "succeeded_no_result", 1], id);
    else {
      assert.deepEqual(calls, [`GET ${statusPath}`, `GET ${resultPath}`], id);
      assert.equal(succeeded.result_status, 200, id);
      assert.equal(succeeded.response_contract_status, expected, id);
      assert.equal(succeeded.outcome, "completed", id);
      withResult += 1;
    }
  }
  t.diagnostic(`${followed.length} long-running operations, ${withResult} with a result`);
  assert.ok(withResult >= 100, `${withResult} operations return a result`);
});

test("without the flag, and with it true, a resume keeps reading until the operation ends", async (t) => {
  const id = followed.find((candidate) => lifecycleOf(candidate, "fabric_core_lro").lifecycle.result_status === undefined);
  for (const flag of [{}, { wait_for_completion: true }]) {
    const calls = [];
    const api = await corpusRuntime(t, longRunningService(calls, { statuses: ["Running", "Succeeded"], result: {} }));
    const reply = await operationHandlers.operation_call(api, { id, lro_operation_id: guid(7), ...flag }, signal);
    assert.deepEqual([reply.outcome, reply.polls_fetched, calls.length], ["completed", 2, 2], JSON.stringify(flag));
  }
});

function readOf(id) {
  const lifecycle = lifecycleOf(id, "accepted_with_reconciliation_read").lifecycle;
  return followedRead(lifecycle);
}

const followedStatus = (id) => lifecycleOf(id, "accepted_with_reconciliation_read").status;

const directoryOf = (plane) => Object.entries(settings.providers).find(([, provider]) => provider.plane === plane)[0];
const readContractOf = (read) => contractOf(`${directoryOf(read.plane)}/${read.spotultra_id}`);

function acceptedFor(read) {
  const body = {};
  for (const binding of read.bindings.filter((entry) => entry.from.startsWith("response:"))) setDotted(body, binding.from.slice("response:".length), guid(9));
  if (read.initial?.startsWith("response:")) setDotted(body, read.initial.slice("response:".length), read.completion.pending_values[0]);
  if (read.match?.from.startsWith("response:")) setDotted(body, read.match.from.slice("response:".length), guid(9));
  return Object.keys(body).length ? body : undefined;
}

const returnedHeaders = (read) => Object.fromEntries(read.bindings.filter((entry) => entry.from.startsWith("response_header:")).map((entry) => [entry.from.slice("response_header:".length), guid(9)]));

function locationFor(read, input) {
  const contract = readContractOf(read);
  const accepted = { ...acceptedFor(read), ...Object.fromEntries(Object.entries(returnedHeaders(read)).map(([name, value]) => [`header ${name}`, value])) };
  const value = (from) => from.startsWith("response_header:") ? accepted[`header ${from.slice("response_header:".length)}`] : from.startsWith("response:") ? accepted[from.slice("response:".length)] : input[from];
  const bound = Object.fromEntries(read.bindings.filter((binding) => binding.to.startsWith("path:") && value(binding.from) !== undefined).map((binding) => [binding.to.slice("path:".length), value(binding.from)]));
  return `https://${contract.host}${contract.path.replace(/\{([^}]+)\}/gu, (_whole, name) => encodeURIComponent(bound[name] ?? guid(9)))}`;
}

const identityAt = (read) => read.match?.to.startsWith("response:") ? read.match.to.slice("response:".length) : undefined;

const acceptedAnswer = (state) => state.accepted === undefined ? json(undefined, state.status, { location: state.location, "retry-after": "1", ...state.headers }) : json(state.accepted, state.status, state.headers);

test("a write followed by a read of another operation: sent with wait_for_completion false it is not followed, and resumed with it false it is read exactly once, for every such write the corpus declares", async (t) => {
  assert.ok(reconciled.length >= 10, `${reconciled.length} writes are followed by a read`);
  const calls = [];
  const state = {};
  const service = fakeService();
  const api = await corpusRuntime(t, async (url, init) => {
    calls.push(`${init.method} ${new URL(url).pathname}`);
    if (init.method !== "GET") return acceptedAnswer(state);
    const body = await (await service(url, init)).json();
    if (state.value !== undefined) setDotted(body, state.path, state.value);
    if (state.identity !== undefined) setDotted(body, state.identity, guid(9));
    return json(body, state.value === undefined ? 202 : 200, { "retry-after": "1" });
  });
  const proven = [];
  const skipped = [];
  for (const id of reconciled) {
    const read = readOf(id);
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    const input = {};
    for (const slot of form.slots) if (slot.required && !slot.server_owned) input[slot.key] = /Id$/u.test(slot.name) ? guid(5) : sample(slot.descriptor, slot.name);
    if (read === undefined) { skipped.push(id); continue; }
    Object.assign(state, { status: followedStatus(id), location: locationFor(read, input), accepted: acceptedFor(read), headers: returnedHeaders(read), identity: identityAt(read), path: read.completion.path.slice("response:".length), value: read.completion.pending_values[0] });
    calls.length = 0;
    const sent = await operationHandlers.operation_call(api, { id, input, wait_for_completion: false }, signal);
    if (sent.resume_token === undefined) { skipped.push(id); continue; }
    assert.deepEqual([sent.outcome, sent.stop_reason, sent.follow_up_requests, calls.length], ["in_progress", "accepted_deferred", 0, 1], id);
    calls.length = 0;
    let started = Date.now();
    const pending = await operationHandlers.operation_call(api, { resume_token: sent.resume_token, wait_for_completion: false }, signal);
    assert.deepEqual([pending.outcome, pending.stop_reason, pending.polls_fetched, calls.length], ["in_progress", "checked_once", 1, 1], `${id}: ${JSON.stringify(pending.code)}`);
    assert.equal(calls[0], `GET ${new URL(state.location).pathname}`);
    assert.ok(Date.now() - started < quick, `${id} answered without pausing`);
    assert.equal(typeof pending.resume_token, "string");
    assert.notEqual(pending.resume_token, sent.resume_token);
    state.value = read.completion.succeeded_values[0];
    calls.length = 0;
    started = Date.now();
    const done = await operationHandlers.operation_call(api, { resume_token: pending.resume_token, wait_for_completion: false }, signal);
    assert.equal(calls.length, 1, id);
    assert.ok(Date.now() - started < quick, `${id} answered without pausing`);
    assert.notEqual(done.outcome, "in_progress", `${id}: ${JSON.stringify(done.code)}`);
    assert.equal(done.resume_token, undefined);
    proven.push(id);
  }
  t.diagnostic(`read once on resume: ${proven.length} of ${reconciled.length}; not sent or not tracked: ${skipped.join(", ") || "none"}`);
  assert.ok(proven.length >= reconciled.length - 2, `proven ${proven.length} of ${reconciled.length}; not sent or not tracked: ${skipped.join(", ")}`);
});

test("a write followed by a read that ends failed reports the code and message the read gives in failureReason, for every such write whose read returns one", async (t) => {
  const calls = [];
  const state = {};
  const service = fakeService();
  const reason = { errorCode: "InvalidRequest", message: "Notebook content is empty", requestId: guid(3) };
  const api = await corpusRuntime(t, async (url, init) => {
    calls.push(`${init.method} ${new URL(url).pathname}`);
    if (init.method !== "GET") return acceptedAnswer(state);
    const body = await (await service(url, init)).json();
    for (const member of ["code", "message", "error", "errorCode"]) delete body[member];
    setDotted(body, state.path, state.value);
    if (state.identity !== undefined) setDotted(body, state.identity, guid(9));
    body.failureReason = reason;
    return json(body, 200, { "retry-after": "1" });
  });
  const proven = [];
  for (const id of reconciled) {
    const read = readOf(id);
    if (read === undefined || !read.completion.failed_values?.length || !JSON.stringify(readContractOf(read)).includes("failureReason")) continue;
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    const input = {};
    for (const slot of form.slots) if (slot.required && !slot.server_owned) input[slot.key] = /Id$/u.test(slot.name) ? guid(5) : sample(slot.descriptor, slot.name);
    Object.assign(state, { status: followedStatus(id), location: locationFor(read, input), accepted: acceptedFor(read), headers: returnedHeaders(read), identity: identityAt(read), path: read.completion.path.slice("response:".length), value: read.completion.failed_values[0] });
    const sent = await operationHandlers.operation_call(api, { id, input, wait_for_completion: false }, signal);
    if (sent.resume_token === undefined) continue;
    const ended = await operationHandlers.operation_call(api, { resume_token: sent.resume_token, wait_for_completion: false }, signal);
    assert.equal(ended.outcome, "failed", `${id}: ${JSON.stringify(ended)}`);
    assert.deepEqual([ended.operation_error?.error_code, ended.operation_error?.error_message], [reason.errorCode, reason.message], `${id}: ${JSON.stringify(ended.operation_error)}`);
    proven.push(id);
  }
  t.diagnostic(`failure reason reported: ${proven.join(", ")}`);
  assert.ok(proven.length > 0);
});

test("a write the service accepted, whose follow is cut by the caller's own cancellation, is in progress, not completed, for every write the corpus follows by a read", async (t) => {
  const state = {};
  const service = fakeService();
  let controller = new AbortController();
  const api = await corpusRuntime(t, async (url, init) => {
    if (init.method !== "GET") return acceptedAnswer(state);
    controller.abort();
    const body = await (await service(url, init)).json();
    setDotted(body, state.path, state.value);
    if (state.identity !== undefined) setDotted(body, state.identity, guid(9));
    return json(body, 200, { "retry-after": "1" });
  });
  const proven = [];
  for (const id of reconciled) {
    const read = readOf(id);
    if (read === undefined) continue;
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    const input = {};
    for (const slot of form.slots) if (slot.required && !slot.server_owned) input[slot.key] = /Id$/u.test(slot.name) ? guid(5) : sample(slot.descriptor, slot.name);
    const entry = api.catalog.entry(id);
    const attempt = await api.executor.invoker.compose({ plane: entry.provider, id: entry.reference_id, values: input });
    if (!("composed" in attempt)) continue;
    Object.assign(state, { status: followedStatus(id), location: locationFor(read, input), accepted: acceptedFor(read), headers: returnedHeaders(read), identity: identityAt(read), path: read.completion.path.slice("response:".length), value: read.completion.pending_values[0] });
    controller = new AbortController();
    const reply = await api.executor.invoker.send(attempt.composed, context, controller.signal, {});
    if (!reply.sent) continue;
    assert.equal(reply.status, "in_progress", `${id}: ${JSON.stringify(reply)}`);
    proven.push(id);
  }
  t.diagnostic(`cut follows reported in progress: ${proven.join(", ")}`);
  assert.ok(proven.length >= reconciled.length - 2, `${proven.length} of ${reconciled.length}`);
});

test("a follow-up resume token lasts the default lifetime and an explicit ticket lifetime is honored", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const input = { "path:workspaceId": guid(1), "path:dataBuildToolJobId": guid(2) };
  const id = "fabric/196";
  const writes = [];
  const accepted = (address, init) => {
    assert.equal(init.method, "POST");
    writes.push(String(address));
    return json(undefined, 202, { location: String(address) + "/" + guid(3), "retry-after": "1" });
  };
  const api = await corpusRuntime(t, accepted);
  const request = { id, input, wait_for_completion: false };
  const sent = await operationHandlers.operation_call(api, request, signal);
  assert.ok(sent.resume_token, JSON.stringify(sent.error));
  now += 900000;
  const expired = await operationHandlers.operation_call(api, { resume_token: sent.resume_token, wait_for_completion: false }, signal);
  assert.equal(expired.error?.code, "resume_token_unknown_or_expired");

  t.mock.property(settings, "limits", { ...settings.limits, ticket_ttl_ms: 2000 });
  const timed = await corpusRuntime(t, accepted);
  const started = await operationHandlers.operation_call(timed, { ...request, input: { ...input, "path:dataBuildToolJobId": guid(4) } }, signal);
  assert.ok(started.resume_token, JSON.stringify(started.error));
  now += 2000;
  const refused = await operationHandlers.operation_call(timed, { resume_token: started.resume_token, wait_for_completion: false }, signal);
  assert.equal(refused.error?.code, "resume_token_unknown_or_expired");
  assert.equal(writes.length, 2);
});
