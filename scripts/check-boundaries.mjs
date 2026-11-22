import { readFile, readdir } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";

const root = fileURLToPath(new URL("../", import.meta.url));
const policy = JSON.parse(await readFile(new URL("../tooling/boundaries.json", import.meta.url), "utf8"));
const packages = new Map();
const failures = [];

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
  const leaf = name.split("/").at(-1);
  const directory = policy.folders?.[name] ?? (name.startsWith("@spotultra/server-") ? `servers/${leaf.slice("server-".length)}` : name === "spotultra-mcp" ? name : leaf);
  const path = resolve(root, "packages", directory);
  const manifest = JSON.parse(await readFile(join(path, "package.json"), "utf8"));
  if (manifest.name !== name) failures.push(`${directory}: package identity does not match the boundary policy`);
  packages.set(name, { path, manifest, allowed });
}

for (const [name, info] of packages) {
  const declared = { ...info.manifest.dependencies, ...info.manifest.devDependencies };
  for (const dependency of Object.keys(declared)) {
    if (packages.has(dependency)) {
      if (!info.allowed.includes(dependency)) failures.push(`${name}: forbidden dependency ${dependency}`);
      if (declared[dependency] !== packages.get(dependency).manifest.version) failures.push(`${name}: internal dependency version mismatch ${dependency}`);
    }
  }
  for (const file of await sourceFiles(join(info.path, "src"))) {
    const source = parse(await readFile(file, "utf8"), { sourceType: "module", plugins: ["typescript"] });
    function inspect(node) {
      if (node === null || typeof node !== "object") return;
      if (Array.isArray(node)) { for (const child of node) inspect(child); return; }
      let specifier;
      if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"].includes(node.type) && node.source?.type === "StringLiteral") specifier = node.source.value;
      if (node.type === "ImportExpression" && node.source?.type !== "StringLiteral") failures.push(`${relative(root, file)}: dynamic module names are forbidden`);
      if (node.type === "TSImportType" && node.argument?.type === "StringLiteral") specifier = node.argument.value;
      if (node.type === "CallExpression" && (node.callee.type === "Import" || (node.callee.type === "Identifier" && node.callee.name === "require"))) {
        if (node.arguments.length !== 1 || node.arguments[0].type !== "StringLiteral") failures.push(`${relative(root, file)}: dynamic module names are forbidden`);
        else specifier = node.arguments[0].value;
      }
      if (specifier?.startsWith(".")) {
        const target = resolve(dirname(file), specifier);
        const outside = relative(info.path, target);
        if (outside === ".." || outside.startsWith(`..${sep}`)) failures.push(`${relative(root, file)}: cross-package filesystem import`);
      } else if (specifier && (isAbsolute(specifier) || specifier.startsWith("file:"))) {
        failures.push(`${relative(root, file)}: absolute filesystem imports are forbidden`);
      } else if (specifier && !specifier.startsWith("node:")) {
        const dependency = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
        if (packages.has(dependency)) {
          if (specifier !== dependency) failures.push(`${relative(root, file)}: internal package deep import`);
          if (!info.allowed.includes(dependency)) failures.push(`${relative(root, file)}: forbidden internal import ${dependency}`);
        }
        if (!(dependency in declared)) failures.push(`${relative(root, file)}: undeclared dependency ${dependency}`);
      }
      for (const value of Object.values(node)) if (value && typeof value === "object") inspect(value);
    }
    inspect(source);
  }
}

const visiting = new Set();
const visited = new Set();
function visit(name) {
  if (visiting.has(name)) { failures.push(`Dependency cycle at ${name}`); return; }
  if (visited.has(name)) return;
  visiting.add(name);
  const info = packages.get(name);
  for (const dependency of Object.keys({ ...info.manifest.dependencies, ...info.manifest.devDependencies })) if (packages.has(dependency)) visit(dependency);
  visiting.delete(name);
  visited.add(name);
}
for (const name of packages.keys()) visit(name);
if (failures.length) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exitCode = 1;
} else process.stdout.write(`Package boundaries verified for ${packages.size} packages.\n`);
