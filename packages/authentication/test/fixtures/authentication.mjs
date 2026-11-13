import { readFile } from "node:fs/promises";
import { GatewayError } from "@spotultra/gateway-core";

const runtime = JSON.parse(await readFile(new URL("../../../spotultra-mcp/config/runtime.json", import.meta.url), "utf8"));
export const timeouts = JSON.parse(await readFile(new URL("./timeouts.json", import.meta.url), "utf8"));

export function authenticationInput(overrides = {}) {
  return {
    home: "/tmp/spotultra-authentication-tests-unused",
    tenant_id: "11111111-1111-4111-8111-111111111111",
    client_id: "22222222-2222-4222-8222-222222222222",
    mode: "own-app",
    settings: {
      ...structuredClone(runtime.authentication),
      token_timeout_ms: timeouts.token_timeout_ms,
      login_timeout_ms: timeouts.login_timeout_ms,
      ...overrides,
    },
  };
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export function gatewayCode(code) {
  return (error) => error instanceof GatewayError && error.code === code;
}

export function nextTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}
