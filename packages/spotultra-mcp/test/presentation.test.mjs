import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { GatewayError } from "@spotultra/gateway-core";
import { errorResult } from "../dist/presentation/error-result.js";
import { presentationConfig } from "../dist/presentation/config.js";
import { errorResult as serverErrorResult } from "../dist/server/create-server.js";
import { serverConfig } from "../dist/server/config.js";
import { launcherFor } from "../dist/instructions/launcher.js";
import { cliEnvironment, temporary } from "./corpus-fixture.mjs";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const settings = JSON.parse(await readFile(new URL("../config/runtime.json", import.meta.url), "utf8"));
const unavailable = '{"error":{"code":"gateway_unavailable","message":"The gateway could not complete the request."}}';

test("shared error projection preserves gateway details and serialized member order", () => {
  assert.equal(JSON.stringify(errorResult(new GatewayError("typed", "Safe message"))), '{"error":{"code":"typed","message":"Safe message"}}');
  assert.equal(JSON.stringify(errorResult(new GatewayError("typed", "Safe message", {}))), '{"error":{"code":"typed","message":"Safe message","details":{}}}');
  const details = { nested: { values: [null, false, 0, "kept"] } };
  const reply = errorResult(new GatewayError("typed", "Safe message", details));
  assert.equal(reply.error.details, details);
  assert.equal(JSON.stringify(reply), '{"error":{"code":"typed","message":"Safe message","details":{"nested":{"values":[null,false,0,"kept"]}}}}');
});

test("unknown failures use the same safe fallback without exposing their properties", () => {
  for (const error of [undefined, null, "private", new Error("private"), { code: "private", message: "private", details: { private: true } }]) {
    assert.equal(JSON.stringify(errorResult(error)), unavailable);
  }
});

test("server exports retain the shared projection and their existing config shape and order", () => {
  assert.equal(serverErrorResult, errorResult);
  assert.deepEqual(presentationConfig.format, { indent: 2, line_end: "\n" });
  assert.equal(JSON.stringify(serverConfig), JSON.stringify({
    errors: {
      unavailable: { code: "gateway_unavailable", message: "The gateway could not complete the request." },
      instructions_schema: { code: "configuration_invalid", message: "The instructions tool schema must declare topic and topics properties." },
      limit_unknown: { code: "configuration_invalid", message: "The gateway tool schema names a limit that the gateway limits do not hold." },
    },
    format: { indent: 2, line_end: "\n", content_type: "text" },
  }));
});

test("CLI errors stay compact on stderr with one newline, empty stdout and exit code 1", async (t) => {
  const directory = await temporary(t, "spotultra-presentation-error-");
  await assert.rejects(execute(process.execPath, [cli, "--unknown-presentation-option", "--home", join(directory, "state")], { env: cliEnvironment(), cwd: directory, timeout: 10000 }), (error) => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    assert.equal(error.stderr, JSON.stringify({ error: { code: "cli_argument_invalid", message: `Unknown option '--unknown-presentation-option'. Run ${launcherFor(settings, cli)} help to list the options.` } }) + "\n");
    return true;
  });
});

test("CLI JSON success output retains two-space indentation and one trailing newline", async (t) => {
  const directory = await temporary(t, "spotultra-presentation-success-");
  const { stdout, stderr } = await execute(process.execPath, [cli, "app", "requirements", "--home", join(directory, "state")], { env: cliEnvironment(), cwd: directory, timeout: 10000 });
  assert.equal(stderr, "");
  assert.equal(stdout, JSON.stringify(JSON.parse(stdout), null, 2) + "\n");
  assert.ok(JSON.parse(stdout).permissions.length > 0);
});
