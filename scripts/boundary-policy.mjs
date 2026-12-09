import { interleave } from "./diagnostic-text.mjs";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";

const portable = (from, to) => relative(from, to).split(sep).join("/");

export function evaluateManifestRules(name, info, declared, packages, messages, failures) {
  for (const dependency of Object.keys(declared)) {
    if (packages.has(dependency)) {
      if (!info.allowed.includes(dependency)) failures.push(interleave(messages.forbiddenDependency, [name, dependency]));
      if (declared[dependency] !== packages.get(dependency).manifest.version) failures.push(interleave(messages.versionMismatch, [name, dependency]));
    }
  }
}

function layer(sourceRoot, path) {
  const local = relative(sourceRoot, path);
  if (local === ".." || local.startsWith(`..${sep}`)) return undefined;
  const [top, child] = local.split(sep);
  return child === undefined ? top.slice(0, top.length - extname(top).length) : top;
}

export function evaluateModuleReference(file, { specifier, dynamic }, context, failures) {
  const { root, policy, name } = context;
  const messages = policy.messages;
  if (dynamic) failures.push(interleave(messages.dynamicModuleName, [portable(root, file)]));
  if (specifier !== undefined && policy.importFreeFolders[name]?.includes(layer(context.sourceRoot, file))) {
    failures.push(interleave(messages.importFree, [portable(root, file), specifier]));
  }
  if (specifier?.startsWith(".")) {
    evaluateRelativeImportRules(file, specifier, context, failures);
  } else if (specifier && (isAbsolute(specifier) || specifier.startsWith("file:"))) {
    failures.push(interleave(messages.absoluteImport, [portable(root, file)]));
  } else if (specifier && !specifier.startsWith("node:")) {
    evaluatePackageImportRules(file, specifier, context, failures);
  }
}
function evaluateRelativeImportRules(file, specifier, context, failures) {
  const { root, policy, name, info, sourceRoot } = context;
  const messages = policy.messages;
  const order = policy.folderOrder[name];
  const wiring = policy.sameTierWiring[name];
  const target = resolve(dirname(file), specifier);
  if (order) {
    const from = layer(context.sourceRoot, file);
    const to = layer(sourceRoot, target);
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
function evaluatePackageImportRules(file, specifier, context, failures) {
  const { root, policy, info, packages, declared } = context;
  const messages = policy.messages;
  const dependency = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
  if (packages.has(dependency)) {
    if (specifier !== dependency) failures.push(interleave(messages.deepImport, [portable(root, file)]));
    if (!info.allowed.includes(dependency)) failures.push(interleave(messages.forbiddenImport, [portable(root, file), dependency]));
  }
  if (!(dependency in declared)) failures.push(interleave(messages.undeclaredDependency, [portable(root, file), dependency]));
}
