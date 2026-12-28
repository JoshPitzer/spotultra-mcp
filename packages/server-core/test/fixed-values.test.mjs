import assert from "node:assert/strict";
import test from "node:test";
import { executorSettings, requestsConfig } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";
import { composeRequest } from "../dist/src/requests/index.js";

const { codes } = requestsConfig.violations;
const { errors, fixed_values: fixedValues, secrets } = requestsConfig;
const SECRET = "s3cr3t-value-never-echoed";
const says = (value) => { const [before, between, after] = fixedValues.refused; return before + JSON.stringify(value) + between + typeof value + after; };

const load = (declared) => loadOperationContractJson(JSON.stringify({ document: "operation-contract", plane: "Fabric", spotultra_id: "70", path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either", ...declared }), executorSettings.contract);
const paged = load({
  operation: "Things_List", method: "GET",
  query_parameters: { members: [{ name: "page", type: "string", required: false }] },
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, pagination: { collection_path: "value", continuation_token_path: "next", token_query_parameter: "page" }, root: { type: "object" }, members: [{ name: "value", type: "array", always_present: true, items: { type: "string" } }, { name: "next", type: "string", always_present: false }] }] },
});
const contract = load({
  operation: "Things_Create", method: "POST",
  query_parameters: { members: [
    { name: "variant", type: "boolean", required: true },
    { name: "kind", type: "string", required: true, fixed_value: "group" },
    { name: "signature", type: "string", required: false, sensitivity: { kind: "credential", when: "always" } },
  ] },
  header_parameters: { members: [{ name: "x-version", type: "string", required: true, fixed_value: "7" }] },
  body: {
    required: true, root: { type: "object" }, additional_properties_allowed: false,
    members: [
      { name: "name", type: "string", required: true },
      { name: "level", type: "string", required: true, fixed_value: "Create" },
      { name: "target.type", type: "string", required: false },
      { name: "target.id", type: "string", required: false },
      { name: "rules", type: "array", required: false, items: { type: "object", members: [{ name: "type", type: "string", required: false }, { name: "text", type: "string", required: false }] } },
    ],
    discriminators: [
      { path: "target.type", ownership: "derived", derived_value: "ById", branches: [{ value: "ById", members: ["target.id"], required: ["target.id"] }] },
      { path: "rules[].type", ownership: "derived", derived_value: "Text", branches: [{ value: "Text", members: ["rules[].text"], required: ["rules[].text"] }] },
    ],
  },
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
});

const base = { "body:name": "Sales" };
const compose = (values, given = { contract, fixed_query: { variant: false } }) => composeRequest({ values, enums: new Map(), limits: executorSettings.limits.requests, ...given });
const refusal = (values, given) => { try { compose(values, given); return undefined; } catch (error) { return error; } };
const wire = ({ method, url, headers, body }) => ({ method, url, headers: { ...headers }, body });

const target = { ...base, "body:target.id": "a" };
const places = [
  { key: "query:variant", path: "variant", value: false, other: true, given: base },
  { key: "query:kind", path: "kind", value: "group", other: "section", given: base },
  { key: "header:x-version", path: "x-version", value: "7", other: 7, given: base },
  { key: "body:level", path: "level", value: "Create", other: "create", given: base },
  { key: "body:target.type", path: "target.type", value: "ById", other: "ByName", given: target },
  { key: "body:target.type", path: "target.type", value: "ById", other: null, given: base },
];

test("the value SpotUltra fixes is accepted in every location, and the request is the one made without it", () => {
  for (const { key, value, given } of places) assert.deepEqual(wire(compose({ ...given, [key]: value })), wire(compose(given)), key);
  const all = { ...target, ...Object.fromEntries(places.map(({ key, value }) => [key, value])) };
  const sent = compose(all);
  assert.deepEqual(wire(sent), wire(compose(target)));
  assert.equal(sent.url, "https://api.fabric.microsoft.com/v1/things?variant=false&kind=group");
  assert.deepEqual(JSON.parse(sent.body), { name: "Sales", level: "Create", target: { type: "ById", id: "a" } });
});

test("another value is refused with the input and the correct value, one entry for each input", () => {
  for (const { key, path, value, other, given } of places) {
    const error = refusal({ ...given, [key]: other });
    assert.equal(error?.code, errors.compose_refused, key);
    assert.deepEqual(error.violations, [{ key, path, code: codes.fixed_value, says: says(value) }], key);
  }
  assert.equal(refusal({ ...base, "query:variant": true, "body:level": "Read" }).violations.length, 2);
});

test("a fixed value inside the objects of a list follows the same rule", () => {
  const plain = { ...base, "body:rules": [{ text: "a" }, { text: "b" }] };
  assert.deepEqual(wire(compose({ ...base, "body:rules": [{ type: "Text", text: "a" }, { text: "b" }] })), wire(compose(plain)));
  const { violations } = refusal({ ...base, "body:rules": [{ type: "Image", text: "a" }] });
  assert.ok(violations.length > 0);
  for (const violation of violations) assert.deepEqual(violation, { key: "body:rules[].type", path: "rules[].type", code: codes.fixed_value, says: says("Text") });
});

test("an owned input with no fixed value, an unknown input and a secret one are refused as before, and no refusal repeats the value given", () => {
  assert.deepEqual(refusal({ "query:page": SECRET }, { contract: paged }).violations, [{ key: "query:page", path: "page", code: codes.unknown_member }]);
  assert.deepEqual(refusal({ ...base, "query:nothing": SECRET }).violations, [{ key: "query:nothing", path: "$root", code: codes.unknown_member, expected_list: 1 }]);
  const secret = refusal({ ...base, "query:signature": SECRET, "query:variant": SECRET });
  assert.equal(secret.code, errors.sensitive_input_unsupported);
  assert.deepEqual(secret.violations.map(({ code }) => code), [codes.secret_refused]);
  assert.ok(secret.reason.includes(secrets.refused));
  for (const error of [secret, refusal({ ...base, "query:variant": SECRET }), refusal({ "query:page": SECRET }, { contract: paged })]) assert.equal(JSON.stringify([error.message, error.reason, error.violations, error.details]).includes(SECRET), false);
});

test("a fixed query the contract does not declare, or fixes to another value, is refused as a corpus fault", () => {
  for (const fixedQuery of [{ absent: true }, { kind: "section" }]) assert.equal(refusal(base, { contract, fixed_query: fixedQuery })?.code, errors.fixed_query_invalid);
});
