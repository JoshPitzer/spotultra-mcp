import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const requested = JSON.parse(await readFile(new URL("../config/setup/permissions.json", import.meta.url), "utf8"));
const published = JSON.parse(await readFile(new URL("../data/published-permissions.json", import.meta.url), "utf8"));
const consentTypes = { user: "User", admin: "Admin" };

test("every permission the setup and sign-in request is one its API publishes, enabled and in the consent class it is listed under", () => {
  for (const api of requested.apis) {
    const source = published.apis.find((entry) => entry.app_id === api.app_id);
    assert.ok(source, `${api.name} (${api.app_id}) has no published permission list in data/published-permissions.json`);
    const byValue = new Map(source.scopes.map((scope) => [scope.value, scope]));
    for (const [consent, scopes] of Object.entries(api.scopes)) {
      for (const value of scopes) {
        const scope = byValue.get(value);
        assert.ok(scope, `${value} is not a permission ${source.name} publishes`);
        assert.equal(scope.enabled, true, `${value} is published by ${source.name} but disabled`);
        assert.equal(scope.type, consentTypes[consent], `${value} is listed as ${consent} but ${source.name} publishes it for ${scope.type} consent`);
      }
    }
  }
});
