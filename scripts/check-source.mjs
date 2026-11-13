import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";

const root = fileURLToPath(new URL("../", import.meta.url));
const policy = JSON.parse(await readFile(new URL("../tooling/boundaries.json", import.meta.url), "utf8"));
const failures = [];

async function inspect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!["node_modules", "dist", ".git", ".cache"].includes(entry.name)) await inspect(path);
    } else if (policy.sourceExtensions.includes(extname(entry.name))) {
      const source = await readFile(path, "utf8");
      const parsed = parse(source, { sourceType: "module", plugins: ["typescript"], attachComment: true });
      if (parsed.comments?.length) failures.push(`${relative(root, path)}: code comments are forbidden`);
    }
  }
}

await inspect(join(root, "packages"));
await inspect(join(root, "scripts"));
if (failures.length) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exitCode = 1;
} else process.stdout.write("Authored source is free of comments.\n");
