import assert from "node:assert/strict";
import test from "node:test";
import { executorSettings, requestsConfig, secretInputMark, secretInputs, secretInputsNotice } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { composeRequest } from "../dist/src/requests/index.js";

const secrets = requestsConfig.secrets;
const codes = requestsConfig.violations.codes;
const errors = requestsConfig.errors;
const always = { kind: "credential", when: "always" };
const SECRET = "s3cr3t-value-never-echoed";

const contract = loadOperationContractJson(JSON.stringify({
  document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Things_Create", method: "POST", path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either",
  query_parameters: { members: [{ name: "label", type: "string", required: false }, { name: "signature", type: "string", required: false, sensitivity: always }] },
  body: {
    required: true, root: { type: "object" }, additional_properties_allowed: false,
    members: [
      { name: "name", type: "string", required: true },
      { name: "options", type: "object", required: false, members: [{ name: "mode", type: "string", required: false }, { name: "passphrase", type: "string", required: false, sensitivity: always }] },
      { name: "entries", type: "array", required: false, items: { type: "object", members: [{ name: "label", type: "string", required: false }, { name: "token", type: "string", required: false, sensitivity: always }] } },
      { name: "source", type: "string", required: false, format: "uri", sensitivity: { kind: "credential", when: "uri_has_userinfo_or_query" } },
    ],
  },
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
}), executorSettings.contract);

const compose = (values) => composeRequest({ contract, values: { "body:name": "Sales", ...values }, enums: new Map(), limits: executorSettings.limits.requests });
const refusal = (values) => { try { compose(values); return undefined; } catch (error) { return error; } };
const guidance = { [secrets.reply.guidance]: { [secrets.reply.instruction]: secrets.guidance.instruction.join(secrets.guidance.address), [secrets.reply.address]: secrets.guidance.address } };

test("a value for a secret input in any location or depth is refused as a secret with the guidance, and the value is never echoed", () => {
  const shapes = [
    [{ "query:signature": SECRET }, "query:signature", "signature"],
    [{ "body:options": { mode: "fast", passphrase: SECRET } }, "body:options.passphrase", "options.passphrase"],
    [{ "body:entries": [{ label: "a" }, { label: "b", token: SECRET }] }, "body:entries[].token", "entries[].token"],
    [{ "body:source": `https://store.example.net/c/file?sig=${SECRET}` }, "body:source", "source"],
    [{ "body:source": `https://reader:${SECRET}@store.example.net/c/file` }, "body:source", "source"],
  ];
  for (const [values, key, path] of shapes) {
    const error = refusal(values);
    assert.equal(error?.code, errors.sensitive_input_unsupported, key);
    assert.deepEqual(error.violations, [{ key, path, code: codes.secret_refused }], key);
    assert.deepEqual(error.details, guidance, key);
    assert.ok(error.reason.includes(key), key);
    assert.ok(error.reason.includes(secrets.refused), key);
    assert.equal(JSON.stringify([error.reason, error.violations, error.details, error.message]).includes(SECRET), false, key);
  }
});

test("the guidance carries the configured address, also inside the instruction on a line of its own", () => {
  const error = refusal({ "query:signature": SECRET });
  const given = error.details[secrets.reply.guidance];
  assert.equal(given[secrets.reply.address], secrets.guidance.address);
  assert.ok(given[secrets.reply.instruction].split("\n").includes(secrets.guidance.address));
});

test("a secret input takes no value at all: an empty one is refused the same way, beside other faults, which wait", () => {
  for (const values of [{ "query:signature": "" }, { "query:signature": null }, { "query:signature": SECRET, "body:unknown": 1, "body:options": { mode: 3 } }]) {
    const error = refusal(values);
    assert.equal(error?.code, errors.sensitive_input_unsupported, JSON.stringify(values));
    assert.deepEqual(error.violations.map((violation) => violation.code), [codes.secret_refused]);
  }
});

test("a member the contract does not declare is still unknown, beside a secret one or inside the same object", () => {
  for (const [values, key, path, taken] of [[{ "query:signatures": SECRET }, "query:signatures", "$root", ["query:label", "body:name", "body:options", "body:entries", "body:source"]], [{ "body:options": { mode: "fast", passkey: SECRET } }, "body:options", "options.passkey", ["mode"]], [{ "body:entries": [{ secret: SECRET }] }, "body:entries", "entries[0].secret", ["label"]]]) {
    const error = refusal(values);
    assert.equal(error?.code, errors.compose_refused, key);
    assert.deepEqual(error.violations, [{ key, path, code: codes.unknown_member, expected_list: 1 }], key);
    assert.deepEqual(error.details, { expected_lists: { 1: taken } });
  }
});

test("the same inputs without a secret compose, and a source address with no user or query still does", () => {
  const composed = compose({ "query:label": "x", "body:options": { mode: "fast" }, "body:entries": [{ label: "a" }], "body:source": "https://store.example.net/c/file" });
  assert.equal(composed.url, "https://api.fabric.microsoft.com/v1/things?label=x");
  assert.deepEqual(composed.display.body, { name: "Sales", options: { mode: "fast" }, entries: [{ label: "a" }], source: "https://store.example.net/c/file" });
});

test("a source address refused for another reason keeps its refusal, without the secret violation or the guidance", () => {
  for (const source of ["http://store.example.net/c/file", "https://store.example.net/c/file#part"]) {
    const error = refusal({ "body:source": source });
    assert.equal(error?.code, errors.sensitive_input_unsupported, source);
    assert.deepEqual(error.violations, [], source);
    assert.equal(error.details, undefined, source);
  }
});

test("the inputs that take a secret are listed by key in every location and depth, each with its condition, and the notice carries the configured instruction and address", () => {
  const listed = secretInputs(contract);
  assert.deepEqual(listed, [
    { key: "body:entries[].token", when: secrets.inputs.when.always },
    { key: "body:options.passphrase", when: secrets.inputs.when.always },
    { key: "query:signature", when: secrets.inputs.when.always },
    { key: "body:source", when: secrets.inputs.when.address },
  ]);
  const notice = secretInputsNotice(listed)[secrets.reply.secret_inputs];
  assert.deepEqual(notice[secrets.reply.members], listed.map((entry) => ({ [secrets.reply.key]: entry.key, [secrets.reply.when]: entry.when })));
  assert.equal(notice[secrets.reply.address], secrets.guidance.address);
  assert.ok(notice[secrets.reply.instruction].split("\n").includes(secrets.guidance.address));
  assert.match(notice[secrets.reply.instruction], /in plaintext/u);
  const byRef = secretInputsNotice([{ key: "g1/query_parameters:signature", when: secrets.inputs.when.always }], secrets.reply.ref)[secrets.reply.secret_inputs];
  assert.deepEqual(byRef[secrets.reply.members], [{ [secrets.reply.ref]: "g1/query_parameters:signature", [secrets.reply.when]: secrets.inputs.when.always }]);
  assert.deepEqual(secretInputMark(secrets.inputs.when.address), { [secrets.reply.secret_input]: { [secrets.reply.when]: secrets.inputs.when.address, [secrets.reply.says]: secrets.inputs.marked.join(secrets.reply.secret_inputs) } });
});

test("a contract with no input that takes a secret gives no notice at all", () => {
  const plain = loadOperationContractJson(JSON.stringify({
    document: "operation-contract", plane: "Fabric", spotultra_id: "71", operation: "Things_Rename", method: "POST", path: "/v1/things/rename", host: "api.fabric.microsoft.com", execution_identity: "either",
    body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [{ name: "name", type: "string", required: true }] },
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
  }), executorSettings.contract);
  assert.deepEqual(secretInputs(plain), []);
  assert.deepEqual(secretInputsNotice(secretInputs(plain)), {});
});
