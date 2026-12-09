import { interleave } from "./diagnostic-text.mjs";
import { readFile, readdir } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import policy from "../tooling/boundaries.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const messages = policy.messages;
const packages = new Map();
const failures = [];

const portable = (from, to) => relative(from, to).split(sep).join("/");

async function sourceFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await sourceFiles(path));
    else if (policy.sourceExtensions.includes(extname(entry.name))) files.push(path);
  }
  return files;
}

for (const [name, allowed] of Object.entries(policy.packages)) {
  const directory = policy.folders[name];
  const path = resolve(root, policy.packagesFolder, directory);
  const manifest = JSON.parse(await readFile(join(path, "package.json"), policy.encoding));
  if (manifest.name !== name) failures.push(interleave(messages.identity, [directory]));
  packages.set(name, { path, manifest, allowed });
}

for (const [name, info] of packages) {
  const declared = { ...info.manifest.dependencies, ...info.manifest.devDependencies };
  for (const dependency of Object.keys(declared)) {
    if (packages.has(dependency)) {
      if (!info.allowed.includes(dependency)) failures.push(interleave(messages.forbiddenDependency, [name, dependency]));
      if (declared[dependency] !== packages.get(dependency).manifest.version) failures.push(interleave(messages.versionMismatch, [name, dependency]));
    }
  }
  const sourceRoot = join(info.path, policy.sourceFolder);
  const order = policy.folderOrder[name];
  const wiring = policy.sameTierWiring[name];
  function layer(path) {
    const local = relative(sourceRoot, path);
    if (local === ".." || local.startsWith(`..${sep}`)) return undefined;
    const [top, child] = local.split(sep);
    return child === undefined ? top.slice(0, top.length - extname(top).length) : top;
  }
  function evaluateImportRules(file, specifier) {
    if (specifier !== undefined && policy.importFreeFolders[name]?.includes(layer(file))) {
      failures.push(interleave(messages.importFree, [portable(root, file), specifier]));
    }
    if (specifier?.startsWith(".")) {
      evaluateRelativeImportRules(file, specifier);
    } else if (specifier && (isAbsolute(specifier) || specifier.startsWith("file:"))) {
      failures.push(interleave(messages.absoluteImport, [portable(root, file)]));
    } else if (specifier && !specifier.startsWith("node:")) {
      evaluatePackageImportRules(file, specifier);
    }
  }
  function evaluateRelativeImportRules(file, specifier) {
    const target = resolve(dirname(file), specifier);
    if (order) {
      const from = layer(file);
      const to = layer(target);
      if (to !== undefined && from !== to) {
        const fromRank = order.findIndex((tier) => tier.includes(from));
        const toRank = order.findIndex((tier) => tier.includes(to));
        const peers = wiring?.[portable(sourceRoot, file)];
        const wired = toRank === fromRank && peers?.includes(portable(sourceRoot, target));
        if (fromRank < 0 || toRank < 0 || (toRank >= fromRank && !wired)) failures.push(interleave(messages.folderOrder, [portable(root, file), from, to]));
      }
    }
    const outside = relative(info.path, target);
    if (outside === ".." || outside.startsWith(`..${sep}`)) failures.push(interleave(messages.crossPackageImport, [portable(root, file)]));
  }
  function evaluatePackageImportRules(file, specifier) {
    const dependency = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
    if (packages.has(dependency)) {
      if (specifier !== dependency) failures.push(interleave(messages.deepImport, [portable(root, file)]));
      if (!info.allowed.includes(dependency)) failures.push(interleave(messages.forbiddenImport, [portable(root, file), dependency]));
    }
    if (!(dependency in declared)) failures.push(interleave(messages.undeclaredDependency, [portable(root, file), dependency]));
  }
  for (const file of await sourceFiles(sourceRoot)) {
    const source = parse(await readFile(file, policy.encoding), { sourceType: policy.parserSourceType, plugins: policy.parserPlugins });
    function inspect(node) {
      if (node === null || typeof node !== "object") return;
      if (Array.isArray(node)) { for (const child of node) inspect(child); return; }
      let specifier;
      if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression", "TSImportType"].includes(node.type) && node.source?.type === "StringLiteral") specifier = node.source.value;
      if (node.type === "TSExternalModuleReference" && node.expression.type === "StringLiteral") specifier = node.expression.value;
      if (node.type === "ImportExpression" && node.source?.type !== "StringLiteral") failures.push(interleave(messages.dynamicModuleName, [portable(root, file)]));
      if (node.type === "CallExpression" && (node.callee.type === "Import" || (node.callee.type === "Identifier" && node.callee.name === "require"))) {
        if (node.arguments.length !== 1 || node.arguments[0].type !== "StringLiteral") failures.push(interleave(messages.dynamicModuleName, [portable(root, file)]));
        else specifier = node.arguments[0].value;
      }
      evaluateImportRules(file, specifier);
      for (const value of Object.values(node)) if (value && typeof value === "object") inspect(value);
    }
    inspect(source);
  }
}

const visiting = new Set();
const visited = new Set();
function visit(name) {
  if (visiting.has(name)) { failures.push(interleave(messages.cycle, [name])); return; }
  if (visited.has(name)) return;
  visiting.add(name);
  const info = packages.get(name);
  for (const dependency of Object.keys({ ...info.manifest.dependencies, ...info.manifest.devDependencies })) if (packages.has(dependency)) visit(dependency);
  visiting.delete(name);
  visited.add(name);
}
for (const name of packages.keys()) visit(name);
if (failures.length) {
  process.stderr.write(failures.join(policy.lineBreak) + policy.lineBreak);
  process.exitCode = 1;
} else process.stdout.write(interleave(messages.verified, [packages.size]) + policy.lineBreak);
