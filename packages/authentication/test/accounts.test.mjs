import assert from "node:assert/strict";
import test from "node:test";
import { SelectedAccountCache } from "../dist/accounts.js";
import { deferred, gatewayCode } from "./fixtures/authentication.mjs";

const selection = Object.freeze({
  homeAccountId: "synthetic-account-one",
  tenantId: "a1111111-1111-4111-8111-111111111111",
  clientId: "22222222-2222-4222-8222-222222222222",
  authority: "https://login.microsoftonline.com/a1111111-1111-4111-8111-111111111111",
  username: "synthetic@example.invalid",
});

function accountFor(value = selection) {
  return { homeAccountId: value.homeAccountId, tenantId: value.tenantId, username: value.username };
}

function runtimeWith(lookup) {
  return {
    app: { getTokenCache: () => ({ getAccountByHomeId: lookup }) },
    accountUnavailable: () => false,
    interactionRequired: () => false,
  };
}

const loginRequired = gatewayCode("auth_login_required");

test("selected account lookup is single-flight, accepts tenant case normalization and is reused after resolution", async () => {
  const cache = new SelectedAccountCache();
  const pending = deferred();
  const account = { ...accountFor(), tenantId: selection.tenantId.toUpperCase() };
  const requested = [];
  const runtime = runtimeWith((homeAccountId) => {
    requested.push(homeAccountId);
    return pending.promise;
  });
  const first = cache.resolve(runtime, selection, 1);
  const second = cache.resolve(runtime, { ...selection }, 1);
  assert.equal(first, second);
  await Promise.resolve();
  assert.deepEqual(requested, [selection.homeAccountId]);
  pending.resolve(account);
  assert.equal(await first, account);
  assert.equal(cache.resolve(runtime, selection, 1), first);
  assert.equal(await cache.resolve(runtime, selection, 1), account);
  assert.equal(requested.length, 1);
});

test("selected account cache keys include runtime, selection, and generation", async () => {
  const cache = new SelectedAccountCache();
  let calls = 0;
  const lookup = async (homeAccountId) => {
    calls += 1;
    return { ...accountFor(), homeAccountId };
  };
  const firstRuntime = runtimeWith(lookup);
  const secondRuntime = runtimeWith(lookup);
  const first = cache.resolve(firstRuntime, selection, 1);
  await first;
  const nextGeneration = cache.resolve(firstRuntime, selection, 2);
  assert.notEqual(nextGeneration, first);
  await nextGeneration;
  const nextRuntime = cache.resolve(secondRuntime, selection, 2);
  assert.notEqual(nextRuntime, nextGeneration);
  await nextRuntime;
  const nextSelection = cache.resolve(secondRuntime, { ...selection, homeAccountId: "synthetic-account-two" }, 2);
  assert.notEqual(nextSelection, nextRuntime);
  await nextSelection;
  assert.equal(calls, 4);
});

test("invalidation clears the cached account, and the next lookup asks again", async () => {
  const cache = new SelectedAccountCache();
  let calls = 0;
  const runtime = runtimeWith(async () => {
    calls += 1;
    return accountFor();
  });
  const cached = cache.resolve(runtime, selection, 4);
  await cached;
  assert.equal(cache.resolve(runtime, selection, 4), cached);
  cache.invalidate();
  const refreshed = cache.resolve(runtime, selection, 4);
  assert.notEqual(refreshed, cached);
  await refreshed;
  cache.clear();
  assert.notEqual(cache.resolve(runtime, selection, 4), refreshed);
  await cache.resolve(runtime, selection, 4);
  assert.equal(calls, 3);
});

test("seeding an account avoids lookup", async () => {
  const cache = new SelectedAccountCache();
  const runtime = runtimeWith(() => assert.fail("seeded account must avoid lookup"));
  const account = accountFor();
  cache.seed(runtime, selection, 7, account);
  assert.equal(await cache.resolve(runtime, selection, 7), account);
});

for (const [name, value] of [
  ["missing", null],
  ["different home account", { ...accountFor(), homeAccountId: "other-account" }],
  ["different tenant", { ...accountFor(), tenantId: "33333333-3333-4333-8333-333333333333" }],
]) {
  test(`a ${name} selected account rejects and can be looked up again`, async () => {
    const cache = new SelectedAccountCache();
    let calls = 0;
    const expected = accountFor();
    const runtime = runtimeWith(async () => ++calls === 1 ? value : expected);
    await assert.rejects(cache.resolve(runtime, selection, 1), loginRequired);
    assert.equal(await cache.resolve(runtime, selection, 1), expected);
    assert.equal(calls, 2);
  });
}
