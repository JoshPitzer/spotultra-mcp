import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { contractOf, guid, liveOperations, sample } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

async function call(api, id, given = {}) {
  const form = await operationHandlers.operation_form(api, { id });
  const input = { ...given };
  for (const slot of form.slots) if (slot.required && !slot.server_owned && input[slot.key] === undefined) input[slot.key] = sample(slot.descriptor, slot.name);
  return operationHandlers.operation_call(api, { id, operation_sha256: form.operation_sha256, input }, signal);
}

const folder = { name: "item/Files/reports", lastModified: "Thu, 15 Jan 2026 10:00:00 GMT", owner: "owner one", group: "group one", permissions: "rwxr-x---", creationTime: "134393250875081036", expiryTime: "0" };
const file = { ...folder, name: "item/Files/reports/summary.json", permissions: "rw-r-----" };
const read = [
  { ...folder, isDirectory: true, eTag: "0x8DF440A3D158358", contentLength: 0 },
  { ...file, eTag: "0x8DF440A3D276468", contentLength: 65808 },
];
const pathList = { "path:workspaceGUID": guid(1), "query:recursive": false, "query:directory": "item/Files" };

test("a OneLake path listing is returned as records, whether the service writes its boolean and integer members as strings or as JSON values, and under either spelling of the entity tag", async (t) => {
  const answers = {
    strings: { paths: [{ ...folder, isDirectory: "true", etag: read[0].eTag, contentLength: "0" }, { ...file, etag: read[1].eTag, contentLength: "65808" }], ContinuationToken: null },
    values: { paths: [{ ...folder, isDirectory: true, etag: read[0].eTag, contentLength: 0 }, { ...file, etag: read[1].eTag, contentLength: 65808 }] },
    spec: { paths: read },
  };
  for (const [form, answer] of Object.entries(answers)) {
    const api = await corpusRuntime(t, async () => json(answer));
    const result = await call(api, "onelake/72", pathList);
    assert.equal(result.code, undefined, `${form}: ${JSON.stringify(result.diagnostic)}`);
    assert.equal(result.http_status, 200);
    assert.deepEqual(JSON.parse(JSON.stringify(result.response.data.paths)), read, form);
    assert.deepEqual(result.items, { total: 2, returned: 2 });
  }
});

test("a string that is not the declared member's value is refused with the member named", async (t) => {
  for (const [member, value] of [["isDirectory", "yes"], ["isDirectory", "TRUE"], ["contentLength", "12.5"], ["contentLength", "0012"]]) {
    const api = await corpusRuntime(t, async () => json({ paths: [{ ...folder, [member]: value }] }));
    const result = await call(api, "onelake/72", pathList);
    assert.equal(result.code, "response_contract_violation", `${member} ${value}`);
    assert.equal(result.diagnostic.path, `response:paths[0].${member}`);
  }
});

function coercedMembers(members, prefix = []) {
  return (members ?? []).flatMap((member) => [
    ...(member.coercion === undefined ? [] : [{ path: [...prefix, ...member.name.split(".")], type: member.type }]),
    ...coercedMembers(member.members, [...prefix, ...member.name.split(".")]),
    ...coercedMembers(member.items?.members, [...prefix, ...member.name.split("."), "[]"]),
  ]);
}

function visit(value, path, change) {
  if (value === null || value === undefined) return [];
  const [head, ...rest] = path;
  if (head === "[]") return value.flatMap((element, index) => rest.length === 0 ? [change(value, index)] : visit(element, rest, change));
  if (rest.length === 0) return head in value ? [change(value, head)] : [];
  return visit(value[head], rest, change);
}

test("every response member the corpus declares as possibly written as a string is read in both forms through the real executor", async (t) => {
  const declared = liveOperations.flatMap((id) => contractOf(id).response.variants.filter((variant) => variant.status === 200).flatMap((variant) => coercedMembers(variant.members).map((member) => ({ id, ...member }))));
  assert.ok(declared.length >= 4, `${declared.length} members declare a coercion`);
  const state = { strings: false, members: [] };
  const service = fakeService();
  const api = await corpusRuntime(t, async (url, init) => {
    const reply = await service(url, init);
    const body = await reply.json();
    if (state.strings) for (const member of state.members) visit(body, member.path, (holder, key) => { holder[key] = String(holder[key]); });
    return json(body, reply.status);
  });
  const operations = new Set(declared.map((member) => member.id));
  for (const id of operations) {
    state.members = declared.filter((member) => member.id === id);
    const read = {};
    for (const strings of [false, true]) {
      state.strings = strings;
      const result = await call(api, id);
      assert.equal(result.code, undefined, `${id} ${strings ? "strings" : "values"}: ${JSON.stringify(result.diagnostic)}`);
      read[strings] = JSON.parse(JSON.stringify(result.response.data));
      for (const member of state.members) {
        const seen = visit(read[strings], member.path, (holder, key) => typeof holder[key]);
        assert.ok(seen.length >= 1, `${id} ${member.path.join(".")} is in the answer`);
        assert.deepEqual([...new Set(seen)], [member.type === "integer" ? "number" : "boolean"], `${id} ${member.path.join(".")}`);
      }
    }
    assert.deepEqual(read.true, read.false, id);
  }
  assert.ok(operations.size >= 3, `${operations.size} operations`);
});
