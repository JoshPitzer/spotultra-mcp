import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import options from "../tooling/build.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
await build({ ...options, absWorkingDir: root });
