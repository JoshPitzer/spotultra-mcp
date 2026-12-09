import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { promisify } from "node:util";
import * as files from "../dist/configuration/files.js";
import * as json from "../dist/configuration/json.js";
import * as resources from "../dist/configuration/resources.js";
import * as schema from "../dist/configuration/schema.js";

const run = promisify(execFile);

test("file helper compatibility exports retain the leaf implementations", () => {
  for (const leaf of [json, resources, schema]) {
    for (const [name, implementation] of Object.entries(leaf)) assert.equal(files[name], implementation, name);
  }
  assert.deepEqual(Object.keys(files).sort(), [...Object.keys(json), ...Object.keys(resources), ...Object.keys(schema)].sort());
});

test("file and resource consumers load without configuration schema compilation", async () => {
  const modules = [
    "configuration/json.js", "configuration/resources.js", "configuration/data-location.js",
    "data/diagnostics.js", "data/cli-registration.js", "data/user-access.js",
  ].map((path) => new URL(`../dist/${path}`, import.meta.url).href);
  const script = `
    import { registerHooks } from "node:module";
    registerHooks({ resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (/\\/configuration\\/(?:files|schema)\\.js$/u.test(resolved.url) ||
          (context.parentURL?.includes("/configuration/") && /^(?:ajv|ajv-formats)(?:\\/|$)/u.test(specifier))) {
        throw new Error("Unexpected configuration validation dependency: " + specifier);
      }
      return resolved;
    } });
    for (const url of ${JSON.stringify(modules)}) await import(url);
  `;
  await run(process.execPath, ["--input-type=module", "--eval", script]);
});
