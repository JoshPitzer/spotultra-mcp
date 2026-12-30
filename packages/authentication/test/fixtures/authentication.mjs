import { readFile } from "node:fs/promises";
import { GatewayError } from "@spotultra/gateway-core";

import settings from "./settings.json" with { type: "json" };
export const timeouts = JSON.parse(await readFile(new URL("./timeouts.json", import.meta.url), "utf8"));

export function authenticationInput(overrides = {}) {
  return {
    home: "/tmp/spotultra-authentication-tests-unused",
    tenant_id: "11111111-1111-4111-8111-111111111111",
    client_id: "22222222-2222-4222-8222-222222222222",
    mode: "own-app",
    settings: {
      ...structuredClone(settings),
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

export function holdFirstSelectionRead(current) {
  const waiting = deferred();
  const response = deferred();
  current.readSelection = async () => {
    if (current.selectionReads === 1) {
      waiting.resolve();
      return response.promise;
    }
    return structuredClone(current.selection);
  };
  return { waiting, response };
}

export function gatewayCode(code) {
  return (error) => error instanceof GatewayError && error.code === code;
}

export function nextTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}
