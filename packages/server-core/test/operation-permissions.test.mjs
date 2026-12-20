import assert from "node:assert/strict";
import test from "node:test";
import { catalogConfig } from "../dist/src/catalog/config.js";
import { loadPermissions } from "../dist/src/catalog/permissions.js";
import { requiredScopes, satisfiesScopes, scopeAdvice, withScopeAdvice } from "../dist/src/execution/scopes.js";

const fixture = id => ({ id: "fixture/" + id, reference_id: String(id), plane: "Fixture", operation: "Read_" + id, execution_identity: "delegated_only" });
const entry = fixture(42);
const group = { any_of: ["Fixture.Read.All", "Fixture.ReadWrite.All"] };
const valid = { kind: "required", all_of: [group] };
const doc = (requirement, operation = entry) => ({
  document: "operation-execution-identity", plane: operation.plane, spotultra_id: operation.reference_id,
  operation: operation.operation, execution_identity: operation.execution_identity, delegated_scopes: requirement,
});
const read = async document => loadPermissions(async path => {
  assert.equal(path, "fixture/42/execution-identity.json");
  return JSON.stringify(document);
}, [entry, { id: "fixture/43", retired: {} }]);

test("catalog attaches an immutable declaration to the live operation only", async () => {
  const [loaded, retired] = await read({ ...doc(valid), authority: [{ source: "fixture", statement: "User" }] });
  assert.deepEqual(loaded.delegated_scopes, valid);
  assert.equal(retired.delegated_scopes, undefined);
  assert.throws(() => loaded.delegated_scopes.all_of[0].any_of.push("Other.All"));
  const details = requiredScopes(loaded, 403, {});
  assert.deepEqual(details.required_scopes, group.any_of);
  assert.deepEqual(Object.keys(scopeAdvice(details, ["Fixture.Read.All"])).sort(), ["scope_hint", "scope_requirements_met"]);
  assert.equal(scopeAdvice(details, ["Fixture.Read.All"]).scope_requirements_met, true);
  assert.deepEqual(requiredScopes(loaded, 500, {}), {});
});

test("a malformed or incompatible execution identity or scope declaration is refused", async () => {
  for (const bad of [
    { ...doc(valid), extra: true }, { ...doc(valid), document: "other" }, { ...doc(valid), plane: "Other" },
    { ...doc(valid), spotultra_id: "43" }, { ...doc(valid), operation: "Other" },
    { ...doc(valid), execution_identity: "either" }, doc(null),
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

test("a partially migrated corpus is rejected even when a whole identity file is missing", async () => {
  const second = fixture(43);
  for (const missingFile of [true, false]) {
    await assert.rejects(loadPermissions(async path => {
      if (path === "fixture/42/execution-identity.json") return JSON.stringify(doc(valid));
      if (missingFile) throw Object.assign(new Error("absent"), { code: "ENOENT" });
      return JSON.stringify(doc(undefined, second));
    }, [entry, second]), { code: "operation_permissions_invalid" });
  }
});

test("application-only identities must declare application-only permissions", async () => {
  const app = { ...entry, execution_identity: "application_only" };
  const load = requirement => loadPermissions(async () => JSON.stringify(doc(requirement, app)), [app]);
  await assert.rejects(load(valid), { code: "operation_permissions_invalid" });
  const [loaded] = await load({ kind: "application_only" });
  assert.deepEqual(loaded.delegated_scopes, { kind: "application_only" });
});

test("identity reads respect catalog concurrency and preserve operation order", async () => {
  const limit = catalogConfig.limits.read_concurrency;
  const entries = Array.from({ length: limit + 1 }, (_, i) => fixture(i + 1));
  let active = 0;
  const loaded = await loadPermissions(async path => {
    const current = entries[Number(path.split("/")[1]) - 1];
    active += 1;
    assert.ok(active <= limit);
    await Promise.resolve();
    active -= 1;
    return JSON.stringify(doc(valid, current));
  }, entries);
  assert.deepEqual(loaded, entries.map(item => ({ ...item, delegated_scopes: valid })));
});

test("a catalog with no live permission declarations fails even if every identity file is missing", async () => {
  const entries = [entry, fixture(43)];
  const error = { code: "operation_permissions_invalid" };
  await assert.rejects(loadPermissions(async () => {
    throw Object.assign(new Error("absent"), { code: "ENOENT" });
  }, entries), error);
  await assert.rejects(loadPermissions(async path => {
    const op = entries.find(item => path === item.id + "/execution-identity.json");
    assert.ok(op);
    return JSON.stringify(doc(undefined, op));
  }, entries), error);
  await assert.rejects(read(doc(undefined)), error);
});

test("an explicit unspecified declaration is valid and grants no optional lookup", async () => {
  const [loaded] = await read(doc({ kind: "unspecified" }));
  assert.deepEqual(loaded.delegated_scopes, { kind: "unspecified" });
  assert.equal(satisfiesScopes(loaded.delegated_scopes, ["Fixture.Read.All"]), false);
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

test("an account that holds the documented scopes is told so once, without the scope lists; one that lacks a scope, or cannot be checked, is given them", async () => {
  const [loaded] = await read({ ...doc(valid), authority: [{ source: "fixture", statement: "User" }] });
  const refused = { http_status: 403, error_code: "FeatureNotAvailable", ...requiredScopes(loaded, 403, {}) };
  const held = withScopeAdvice(refused, ["Fixture.Read.All"]);
  assert.deepEqual(Object.keys(held).sort(), ["error_code", "http_status", "scope_hint", "scope_requirements_met"]);
  assert.equal(held.scope_requirements_met, true);
  assert.match(held.scope_hint, /FeatureNotAvailable, which does not name a permission, and the signed-in account holds the scopes/u);
  const lacking = withScopeAdvice(refused, []);
  assert.deepEqual([lacking.required_scopes, lacking.not_granted, lacking.missing_scope_groups, lacking.scope_requirements_met], [group.any_of, group.any_of, [group.any_of], false]);
  assert.deepEqual(lacking.scope_requirements, refused.scope_requirements);
  const unchecked = withScopeAdvice(refused, undefined);
  assert.deepEqual(unchecked.required_scopes, group.any_of);
  assert.equal(typeof unchecked.scope_hint, "string");
});
