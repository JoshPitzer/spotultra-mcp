import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { authenticationInput, gatewayCode } from "./fixtures/authentication.mjs";

const launches = [];
let launchError;
mock.module("node:child_process", {
  exports: {
    execFile: (command, args, options, callback) => {
      launches.push({ command, args, options });
      callback(launchError);
    },
  },
});

const { openBrowser } = await import("../dist/browser.js");

function setup(browser = { command: "synthetic-browser", arguments: ["--new-window"] }) {
  launches.length = 0;
  launchError = undefined;
  return authenticationInput({ browser: { [process.platform]: browser } });
}

test("browser launch preserves configured command, argument order, URL normalization, and timeout", async () => {
  for (const browser of [
    { command: "open", arguments: [] },
    { command: "rundll32", arguments: ["url.dll,FileProtocolHandler"] },
  ]) {
    const input = setup(browser);
    await openBrowser(input, "https://LOGIN.microsoftonline.com:443/tenant/oauth2/authorize?scope=a%20b&state=test");
    assert.deepEqual(launches, [{
      command: browser.command,
      args: [...browser.arguments, "https://login.microsoftonline.com/tenant/oauth2/authorize?scope=a%20b&state=test"],
      options: { windowsHide: true, timeout: input.settings.login_timeout_ms },
    }]);
  }
});

test("browser refuses other protocols, origins, ports, and URL credentials before launching", async () => {
  const input = setup();
  for (const url of [
    "http://login.microsoftonline.com/authorize",
    "https://other.example.invalid/authorize",
    "https://login.microsoftonline.com:444/authorize",
    "https://username@login.microsoftonline.com/authorize",
    "https://:password@login.microsoftonline.com/authorize",
  ]) {
    await assert.rejects(openBrowser(input, url), gatewayCode("auth_browser_refused"));
  }
  assert.deepEqual(launches, []);
});

test("browser uses the configured authority origin", async () => {
  const input = setup();
  input.settings.authority_origin = "https://login.example.invalid";
  await openBrowser(input, "https://login.example.invalid/authorize");
  await assert.rejects(openBrowser(input, "https://login.microsoftonline.com/authorize"), gatewayCode("auth_browser_refused"));
  assert.equal(launches.length, 1);
});

test("malformed browser and authority URLs retain URL parsing errors", async () => {
  const input = setup();
  await assert.rejects(openBrowser(input, "invalid URL"), TypeError);
  input.settings.authority_origin = "invalid authority";
  await assert.rejects(openBrowser(input, "https://login.microsoftonline.com/authorize"), TypeError);
  assert.deepEqual(launches, []);
});

test("missing platform launcher retains its typed refusal", async () => {
  const input = setup();
  input.settings.browser = {};
  await assert.rejects(openBrowser(input, "https://login.microsoftonline.com/authorize"), gatewayCode("auth_platform_unsupported"));
  assert.deepEqual(launches, []);
});

test("process launch failures and timeouts retain the browser-unavailable error mapping", async () => {
  for (const failure of [new Error("launch failed"), Object.assign(new Error("timed out"), { killed: true, signal: "SIGTERM" })]) {
    const input = setup();
    launchError = failure;
    await assert.rejects(openBrowser(input, "https://login.microsoftonline.com/authorize"), gatewayCode("auth_browser_unavailable"));
    assert.equal(launches.length, 1);
  }
});
