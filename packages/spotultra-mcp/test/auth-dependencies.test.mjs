import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { mock } from "node:test";

const settings = JSON.parse(await readFile(new URL("../config/onboarding/auth-dependencies.json", import.meta.url), "utf8"));
const health = { current: undefined };
mock.module("@spotultra/authentication", { namedExports: { dependencyHealth: async () => health.current } });
const { authDependencies } = await import("../dist/onboarding/auth-dependencies.js");
const configuration = { identity: { name: "spotultra-mcp", version: "9.9.9" } };

test("a failed load names the error and the reinstall command with the install scripts allowed", async () => {
  health.current = { state: "failed", protection: "dpapi-current-user", reason: "Cannot find module keytar.node" };
  const reply = await authDependencies(configuration);
  assert.equal(reply.state, "failed");
  assert.equal(reply.error, "Cannot find module keytar.node");
  assert.ok(reply.message.includes("Cannot find module keytar.node"));
  assert.ok(reply.message.includes(`npm install -g spotultra-mcp@9.9.9 --ignore-scripts=false --allow-scripts=${settings.allow_scripts.join(settings.list_separator)}`));
});

test("a loaded state says the npm install-scripts notice is informational", async () => {
  health.current = { state: "loaded", protection: "dpapi-current-user" };
  const reply = await authDependencies(configuration);
  assert.deepEqual({ ...reply, message: undefined }, { state: "loaded", protection: "dpapi-current-user", message: undefined });
  assert.ok(reply.message.includes("dpapi-current-user"));
  assert.ok(reply.message.includes("informational"));
});

test("an unsupported platform is reported without an error", async () => {
  health.current = { state: "unsupported", protection: null };
  const reply = await authDependencies(configuration);
  assert.equal(reply.state, "unsupported");
  assert.equal(reply.error, undefined);
});
