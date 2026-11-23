import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import boundaries from "../tooling/boundaries.json" with { type: "json" };
import policy from "../tooling/source.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const failures = [];

function interleave(parts, values) {
  return parts.map((part, index) => index < values.length ? part + values[index] : part).join("");
}

async function inspect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!policy.skippedFolders.includes(entry.name)) await inspect(path);
    } else if (boundaries.sourceExtensions.includes(extname(entry.name))) {
      const source = await readFile(path, policy.encoding);
      const parsed = parse(source, { sourceType: policy.parserSourceType, plugins: policy.parserPlugins, attachComment: true });
      if (parsed.comments?.length) failures.push(interleave(policy.messages.comments, [relative(root, path)]));
    }
  }
}

for (const directory of policy.roots) await inspect(join(root, directory));
if (failures.length) {
  process.stderr.write(failures.join(policy.lineBreak) + policy.lineBreak);
  process.exitCode = 1;
} else process.stdout.write(policy.messages.clean + policy.lineBreak);
