import { interleave } from "./diagnostic-text.mjs";
import { readFile } from "node:fs/promises";
import { walkFiles } from "./walk-files.mjs";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import boundaries from "../tooling/boundaries.json" with { type: "json" };
import policy from "../tooling/source.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const failures = [];

for (const directory of policy.roots) {
  for await (const path of walkFiles(join(root, directory), {
    directory: (entry) => !policy.skippedFolders.includes(entry.name),
    file: (entry) => boundaries.sourceExtensions.includes(extname(entry.name)),
  })) {
    const source = await readFile(path, policy.encoding);
    const parsed = parse(source, { sourceType: policy.parserSourceType, plugins: policy.parserPlugins, attachComment: true });
    if (parsed.comments?.length) failures.push(interleave(policy.messages.comments, [relative(root, path).split(sep).join("/")]));
  }
}
if (failures.length) {
  process.stderr.write(failures.join(policy.lineBreak) + policy.lineBreak);
  process.exitCode = 1;
} else process.stdout.write(policy.messages.clean + policy.lineBreak);
