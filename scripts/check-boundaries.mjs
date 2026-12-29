import { evaluateManifestRules, evaluateModuleReference } from "./boundary-policy.mjs";
import { evaluateManifestGraph } from "./manifest-graph.mjs";
import { walkModuleSpecifiers } from "./module-specifiers.mjs";
import { interleave } from "./diagnostic-text.mjs";
import { readFile } from "node:fs/promises";
import { walkFiles } from "./walk-files.mjs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import policy from "../tooling/boundaries.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const messages = policy.messages;
const packages = new Map();
const failures = [];

for (const [name, allowed] of Object.entries(policy.packages)) {
  const directory = policy.folders[name];
  const path = resolve(root, policy.packagesFolder, directory);
  const manifest = JSON.parse(await readFile(join(path, "package.json"), policy.encoding));
  if (manifest.name !== name) failures.push(interleave(messages.identity, [directory]));
  packages.set(name, { path, manifest, declared: { ...manifest.dependencies, ...manifest.devDependencies }, allowed });
}

for (const [name, info] of packages) {
  const { declared } = info;
  evaluateManifestRules(name, info, declared, packages, messages, failures);
  const sourceRoot = join(info.path, policy.sourceFolder);
  const context = { root, policy, packages, name, info, declared, sourceRoot };
  for (const file of await Array.fromAsync(walkFiles(sourceRoot, {
    directory: () => true,
    file: (entry) => policy.sourceExtensions.includes(extname(entry.name)),
  }))) {
    const source = parse(await readFile(file, policy.encoding), { sourceType: policy.parserSourceType, plugins: policy.parserPlugins });
    walkModuleSpecifiers(source, (reference) => evaluateModuleReference(file, reference, context, failures));
  }
}

evaluateManifestGraph(packages, messages, failures);
if (failures.length) {
  process.stderr.write(failures.join(policy.lineBreak) + policy.lineBreak);
  process.exitCode = 1;
} else process.stdout.write(interleave(messages.verified, [packages.size]) + policy.lineBreak);
