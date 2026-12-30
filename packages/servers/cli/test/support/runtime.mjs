import { createCliRuntime } from "../../dist/src/runtime.js";
import { context } from "./config.mjs";
import { corpusRoot } from "./corpus.mjs";
import { dataFolder } from "./fixtures.mjs";

export const credentials = { acquire: async () => "token" };

export async function cliRuntime(t) {
  const data = await dataFolder(t);
  const cli = await createCliRuntime({ corpus_root: corpusRoot, catalog_root: data.catalog, downloads_root: data.downloads, credentials, invocation: async () => context, redact: (value) => value });
  t.after(() => cli.close());
  return { cli, data };
}
