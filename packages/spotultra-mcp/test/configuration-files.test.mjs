import { execFile } from "node:child_process";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);

test("file and resource consumers load without configuration schema compilation", async () => {
  const modules = [
    "configuration/json.js", "configuration/resources.js", "configuration/data-location.js",
    "data/diagnostics.js", "data/cli-registration.js", "data/user-access.js",
  ].map((path) => new URL(`../dist/${path}`, import.meta.url).href);
  const script = `
    import { registerHooks } from "node:module";
    registerHooks({ resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (/\\/configuration\\/schema\\.js$/u.test(resolved.url) ||
          (context.parentURL?.includes("/configuration/") && /^(?:ajv|ajv-formats)(?:\\/|$)/u.test(specifier))) {
        throw new Error("Unexpected configuration validation dependency: " + specifier);
      }
      return resolved;
    } });
    for (const url of ${JSON.stringify(modules)}) await import(url);
  `;
  await run(process.execPath, ["--input-type=module", "--eval", script]);
});
