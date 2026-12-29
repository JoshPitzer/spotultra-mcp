import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const settings = JSON.parse(readFileSync(new URL("../../../../test/support/corpus.json", import.meta.url), "utf8"));

test("CLI support imports independently while the integration facade still requires a corpus", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cli-missing-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const modules = Object.fromEntries(["ids", "fixtures", "config", "tenant", "server", "corpus", "harness"].map((name) => [name, new URL(`./support/${name}.mjs`, import.meta.url).href]));
  const script = `
    import assert from "node:assert/strict";
    import { mock } from "node:test";
    const modules = ${JSON.stringify(modules)};
    mock.module(${JSON.stringify(new URL("../dist/src/runtime.js", import.meta.url).href)}, { namedExports: { createCliRuntime: () => assert.fail("runtime created during import") } });
    mock.module(${JSON.stringify(new URL("../dist/src/server/index.js", import.meta.url).href)}, { namedExports: { createCliServer: () => assert.fail("server created during import") } });
    const ids = await import(modules.ids);
    const fixtures = await import(modules.fixtures);
    const config = await import(modules.config);
    const { tenant } = await import(modules.tenant);
    assert.equal(ids.guid(1), "00000000-0000-4000-8000-000000000001");
    assert.equal(typeof fixtures.dataFolder, "function");
    assert.equal(typeof config.errors, "object");
    const fake = tenant({ local: () => new Response("ok") }, () => ({ method: "GET", path: "/local" }));
    assert.equal(await (await fake.fetch("https://example.test/local", { method: "GET" })).text(), "ok");
    assert.equal(typeof (await import(modules.server)).server, "function");
    for (const name of ["corpus", "harness"]) {
      await assert.rejects(import(modules[name]), { message: ${JSON.stringify(settings.missing)}.replace("{path}", ${JSON.stringify(root)}).replace("{variable}", ${JSON.stringify(settings.corpus_environment_variable)}) });
    }
  `;
  execFileSync(process.execPath, ["--experimental-test-module-mocks", "--input-type=module", "-e", script], { env: { ...process.env, [settings.corpus_environment_variable]: root }, encoding: "utf8" });
});
