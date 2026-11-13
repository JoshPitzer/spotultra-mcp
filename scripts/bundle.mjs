import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const options = JSON.parse(await readFile(new URL("../tooling/build.json", import.meta.url), "utf8"));
await build({ ...options, absWorkingDir: root });
