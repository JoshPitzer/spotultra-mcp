import { interleave } from "./diagnostic-text.mjs";

export function evaluateManifestGraph(packages, messages, failures) {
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
}
