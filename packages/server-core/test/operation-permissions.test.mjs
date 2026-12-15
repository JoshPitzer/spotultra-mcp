import assert from "node:assert/strict";
import test from "node:test";
import { loadPermissions } from "../dist/src/catalog/permissions.js";
import { requiredScopes, satisfiesScopes, scopeAdvice } from "../dist/src/execution/scopes.js";

const entry = { id: "fixture/42", execution_identity: "delegated_only" };
const group = { any_of: ["Fixture.Read.All", "Fixture.ReadWrite.All"] };
const valid = { kind: "required", all_of: [group] };
const doc = requirement => ({ document: "operation-permissions", operations: { [entry.id]: requirement } });
const read = async document => loadPermissions(async path => {
  assert.equal(path, "operation-permissions.json");
  return JSON.stringify(document);
}, [entry, { id: "fixture/43", retired: {} }]);

test("catalog attaches an immutable declaration to the live operation only", async () => {
  const [loaded, retired] = await read(doc(valid));
  assert.deepEqual(loaded.delegated_scopes, valid);
  assert.equal(retired.delegated_scopes, undefined);
  assert.throws(() => loaded.delegated_scopes.all_of[0].any_of.push("Other.All"));
  const details = requiredScopes(loaded, 403, {});
  assert.deepEqual(details.required_scopes, group.any_of);
  assert.deepEqual(scopeAdvice(details, ["Fixture.Read.All"]).missing_scope_groups, []);
  assert.deepEqual(requiredScopes(loaded, 500, {}), {});
});

test("an incomplete, malformed or incompatible permissions file is refused", async () => {
  for (const bad of [
    { ...doc(valid), extra: true }, { document: "operation-permissions", operations: {} },
    { document: "operation-permissions", operations: { "fixture/43": valid } },
    doc({ kind: "application_only" }), doc({ kind: "unspecified", all_of: [] }),
    doc({ kind: "required", all_of: [] }), doc({ kind: "required", all_of: [{ any_of: [] }] }),
    doc({ kind: "required", all_of: [{ any_of: ["Bad Scope"] }] }),
    doc({ kind: "required", all_of: [{ any_of: ["User.Read.All", "user.read.all"] }] }),
    doc({ kind: "required", all_of: [{ ...group, when: { input: "body:name", present: true, equals: "x" } }] }),
    doc({ kind: "required", all_of: [{ ...group, when: { input: "body:name", present: false } }] }),
    doc({ kind: "required", all_of: [{ ...group, item_type_from: "body:name" }] }),
  ]) await assert.rejects(read(bad), { code: "operation_permissions_invalid" });
  await assert.rejects(loadPermissions(async () => "bad json", [entry]), { code: "operation_permissions_invalid" });
  await assert.rejects(loadPermissions(async () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); }, [entry]), { code: "EACCES" });
});

test("an older corpus never grants optional lookups by omission or a fallback to evidence", async () => {
  const paths = [];
  const [loaded] = await loadPermissions(async path => {
    paths.push(path);
    throw Object.assign(new Error("absent"), { code: "ENOENT" });
  }, [entry]);
  assert.deepEqual(paths, ["operation-permissions.json"]);
  assert.equal(satisfiesScopes(loaded.delegated_scopes, ["Fixture.Read.All"]), false);
  assert.deepEqual(requiredScopes(loaded, 401, {}), {});
});

test("unresolved context does not produce a definitive missing permission diagnosis", () => {
  const conditional = { ...entry, delegated_scopes: { kind: "required", all_of: [
    group, { when: { context: "The definition changes a setting." }, any_of: ["Fixture.Execute.All"] },
  ] } };
  const details = requiredScopes(conditional, 401, {});
  assert.equal(scopeAdvice(details, ["Fixture.Read.All"]).scope_requirements_met, null);
  assert.equal(scopeAdvice(details, ["Fixture.Read.All", "Fixture.Execute.All"]).scope_requirements_met, true);
  assert.deepEqual(scopeAdvice(details, []).missing_scope_groups, [group.any_of]);
  assert.equal(satisfiesScopes({ kind: "inherited" }, []), false);
  assert.equal(satisfiesScopes({ kind: "application_only" }, ["Fixture.Read.All"]), false);
  assert.equal(satisfiesScopes({ kind: "none" }, []), true);
});
