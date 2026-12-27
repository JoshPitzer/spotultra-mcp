import assert from "node:assert/strict";
import test from "node:test";
import { executorSettings, requestsConfig } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { composeRequest } from "../dist/src/requests/index.js";

const { codes, bounds } = requestsConfig.violations;
const always = { kind: "credential", when: "always" };
const uuid = "00000000-0000-4000-8000-000000000001";

const contract = loadOperationContractJson(JSON.stringify({
  document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Things_Create", method: "POST", path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either",
  query_parameters: { members: [{ name: "count", type: "integer", required: false, minimum: 1, maximum: 5 }] },
  body: {
    required: true, root: { type: "object" }, additional_properties_allowed: false,
    members: [
      { name: "name", type: "string", required: true, max_length: 5 },
      { name: "mode", type: "string", required: false, enum_ref: 1 },
      { name: "folder.id", type: "string", required: false, format: "uuid" },
      { name: "parts", type: "array", required: false, max_items: 3, items: { type: "object", members: [
        { name: "path", type: "string", required: true, pattern: "^[a-z]+$" }, { name: "mode", type: "string", required: false, enum_ref: 1 }, { name: "owner.id", type: "string", required: false }, { name: "key", type: "string", required: false, sensitivity: always },
      ] } },
      { name: "login.kind", type: "string", required: false }, { name: "login.user", type: "string", required: false }, { name: "login.workspace", type: "string", required: false }, { name: "login.secret", type: "string", required: false, sensitivity: always },
      { name: "address", type: "string", required: false, format: "uri", sensitivity: { kind: "credential", when: "uri_has_userinfo_or_query" } },
    ],
    discriminators: [{ path: "login.kind", ownership: "person_owned", branches: [{ value: "Basic", members: ["login.user", "login.secret"], required: ["login.user"] }, { value: "Workspace", members: ["login.workspace"], required: ["login.workspace"] }] }],
  },
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
}), executorSettings.contract);

const modes = ["Fast", "Slow"];
const enums = new Map([[1, { type: "string", closed: true, values: modes, choices: { values: modes } }]]);
const refusal = (values) => { try { composeRequest({ contract, values: { "body:name": "Sales", ...values }, enums, limits: executorSettings.limits.requests }); return undefined; } catch (error) { return error; } };
const inputs = ["query:count", "body:name", "body:mode", "body:parts", "body:address", { "body:folder": ["id"], "body:login": ["kind", "user", "workspace"] }];

test("each kind of violation states what the input takes, also inside lists and objects", () => {
  const cases = [
    [{ "query:count": "x" }, { path: "count", code: codes.wrong_type, expected: "integer" }],
    [{ "body:parts": "x" }, { path: "parts", code: codes.wrong_type, expected: "array" }],
    [{ "body:parts": [{ path: 1 }] }, { path: "parts[0].path", code: codes.wrong_type, expected: "string" }],
    [{ "body:parts": [{ path: "a", owner: 1 }] }, { path: "parts[0].owner", code: codes.wrong_type, expected: "object" }],
    [{ "body:parts": [{}] }, { path: "parts[0].path", code: codes.missing_required, expected: "string" }],
    [{ "query:count": 9 }, { path: "count", code: codes.constraint_violated, bound: bounds.maximum, expected: 5 }],
    [{ "query:count": 0 }, { path: "count", code: codes.constraint_violated, bound: bounds.minimum, expected: 1 }],
    [{ "body:name": "Longer" }, { path: "name", code: codes.constraint_violated, bound: bounds.max_length, expected: 5 }],
    [{ "body:folder.id": "x" }, { path: "folder.id", code: codes.constraint_violated, bound: bounds.format, expected: "uuid" }],
    [{ "body:parts": [{ path: "A" }] }, { path: "parts[0].path", code: codes.constraint_violated, bound: bounds.pattern, expected: "^[a-z]+$" }],
    [{ "body:mode": "Medium" }, { path: "mode", code: codes.value_not_permitted, expected_list: 1 }, modes],
    [{ "body:parts": [{ path: "a", mode: "Medium" }] }, { path: "parts[0].mode", code: codes.value_not_permitted, expected_list: 1 }, modes],
    [{ "body:parts": [{ path: "a", other: 1 }] }, { path: "parts[0].other", code: codes.unknown_member, expected_list: 1 }, ["path", "mode", { owner: ["id"] }]],
    [{ "body:other": 1 }, { path: "$root", code: codes.unknown_member, expected_list: 1 }, inputs],
    [{ "body:login.kind": "None" }, { path: "login.kind", code: codes.value_not_permitted, expected_list: 1 }, ["Basic", "Workspace"]],
    [{ "body:login.kind": "Basic", "body:login.user": "a", "body:login.workspace": "b" }, { path: "login.workspace", code: codes.unknown_member, expected_list: 1 }, [{ "body:login": ["user"] }]],
  ];
  for (const [values, violation, list] of cases) {
    const error = refusal(values);
    const label = JSON.stringify(values);
    assert.equal(error?.code, requestsConfig.errors.compose_refused, label);
    assert.deepEqual(error.violations.map(({ key: _key, ...entry }) => entry), [violation], label);
    assert.deepEqual(error.details, list === undefined ? undefined : { expected_lists: { 1: list } }, label);
  }
});

test("a list several violations share is stated once", () => {
  const error = refusal({ "body:mode": "a", "body:parts": [{ path: "a", mode: "b" }, { path: "a", mode: "c", other: 1 }], "body:other": 1, "body:another": 1 });
  assert.deepEqual(error.violations.map(({ path, expected_list: list }) => [path, list]).sort(), [["$root", 1], ["$root", 1], ["mode", 2], ["parts[0].mode", 2], ["parts[1].mode", 2], ["parts[1].other", 3]]);
  assert.deepEqual(error.details, { expected_lists: { 1: inputs, 2: modes, 3: ["path", "mode", { owner: ["id"] }] } });
});

test("a refusal for an input that can take a secret stays bare, repeats no value, and no list offers a secret input", () => {
  assert.deepEqual(refusal({ "body:address": 5 }).violations, [{ key: "body:address", path: "address", code: codes.wrong_type }]);
  assert.deepEqual(refusal({ "body:address": "not an address" }).violations, [{ key: "body:address", path: "address", code: codes.constraint_violated, bound: bounds.format }]);
  assert.deepEqual(refusal({ "body:login.secret": "s3cret" }).violations.map(({ code }) => code), [codes.secret_refused]);
  for (const values of [{ "body:other": "s3cret" }, { "body:parts": [{ path: "a", keys: "s3cret" }] }, { "body:folder.id": "s3cret" }]) assert.equal(JSON.stringify([refusal(values).violations, refusal(values).details]).includes("s3cret"), false);
});

test("a request that is correct is composed as before", () => {
  assert.equal(refusal({ "query:count": 2, "body:mode": "Fast", "body:folder.id": uuid, "body:parts": [{ path: "a", mode: "Slow" }] }), undefined);
});
