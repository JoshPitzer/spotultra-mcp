import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import policy from "../tooling/literals.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const allowedNumbers = new Set(policy.allowedNumbers);
const allowedStrings = new Set(policy.allowedStrings);
const valueExpressions = new Set(policy.valueExpressionTypes);
const moduleDeclarations = new Set(policy.moduleDeclarationTypes);
const skippedModuleFields = new Set(policy.moduleDeclarationSkippedFields);
const ignoredFields = new Set(policy.ignoredFields);
const propertyOperators = new Set(policy.propertyOperators);
const sources = [];
const tags = new Set();
const findings = [];

function interleave(parts, values) {
  return parts.map((part, index) => index < values.length ? part + values[index] : part).join("");
}

async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await collect(path);
    else if (policy.extensions.includes(extname(entry.name))) sources.push(path);
  }
}

function children(node, visit) {
  for (const [field, value] of Object.entries(node)) {
    if (ignoredFields.has(field)) continue;
    if (Array.isArray(value)) for (const child of value) visit(child, node, field);
    else if (value !== null && typeof value === "object") visit(value, node, field);
  }
}

function isNode(value) {
  return value !== null && typeof value === "object" && typeof value.type === "string";
}

function isTypeof(node) {
  return node.type === "UnaryExpression" && node.operator === policy.typeofOperator;
}

function structural(node, parent, field) {
  if (policy.keyParents[parent.type] === field) return true;
  if (parent.type === "BinaryExpression" && (isTypeof(parent.left) || isTypeof(parent.right))) return true;
  if (parent.type === "BinaryExpression" && propertyOperators.has(parent.operator) && field === "left") return true;
  return false;
}

function inspect(file, record) {
  function visit(node, parent, field, typed) {
    if (!isNode(node)) return;
    if (moduleDeclarations.has(node.type) && node.source) {
      for (const [name, value] of Object.entries(node)) {
        if (skippedModuleFields.has(name) || ignoredFields.has(name)) continue;
        if (Array.isArray(value)) for (const child of value) visit(child, node, name, typed);
        else if (isNode(value)) visit(value, node, name, typed);
      }
      return;
    }
    if (valueExpressions.has(node.type)) {
      for (const [name, value] of Object.entries(node)) {
        if (ignoredFields.has(name) || !isNode(value) && !Array.isArray(value)) continue;
        const next = typed || name !== policy.valueExpressionField;
        if (Array.isArray(value)) for (const child of value) visit(child, node, name, next);
        else visit(value, node, name, next);
      }
      return;
    }
    const inType = typed || node.type.startsWith(policy.typePrefix);
    record(node, parent, field, inType);
    children(node, (child, owner, name) => visit(child, owner, name, inType));
  }
  return visit;
}

for (const directory of policy.roots) await collect(join(root, directory));
const parsed = [];
for (const path of sources) {
  const program = parse(await readFile(path, policy.encoding), { sourceType: policy.parserSourceType, plugins: policy.parserPlugins }).program;
  parsed.push({ path, program });
  inspect(path, (node, parent, field, typed) => {
    if (typed && node.type === "StringLiteral") tags.add(node.value);
  })(program, null, null, false);
}

for (const { path, program } of parsed) {
  const file = relative(root, path);
  const report = (node, label, text) => findings.push(interleave(policy.formats.finding, [file, node.loc.start.line, label, text]));
  inspect(path, (node, parent, field, typed) => {
    if (typed || parent === null) return;
    if (node.type === "StringLiteral") {
      if (allowedStrings.has(node.value) || tags.has(node.value) || structural(node, parent, field)) return;
      report(node, policy.labels.string, JSON.stringify(node.value));
    } else if (node.type === "NumericLiteral" || node.type === "BigIntLiteral") {
      const negative = parent.type === "UnaryExpression" && parent.operator === policy.negation;
      if (allowedNumbers.has(node.value) && !(negative && node.value === 0)) return;
      if (policy.keyParents[parent.type] === field) return;
      report(node, policy.labels.number, String(node.value));
    } else if (node.type === "RegExpLiteral") {
      report(node, policy.labels.regex, interleave(policy.formats.regex, [node.pattern, node.flags]));
    } else if (node.type === "TemplateLiteral") {
      const text = node.quasis.map((part) => part.value.raw).join("");
      if (text.length) report(node, policy.labels.template, JSON.stringify(text));
    }
  })(program, null, null, false);
}

if (findings.length) {
  process.stderr.write(findings.join(policy.lineBreak) + policy.lineBreak + interleave(policy.formats.summary, [findings.length, policy.labels.summary]) + policy.lineBreak);
  process.exitCode = 1;
} else process.stdout.write(policy.labels.clean + policy.lineBreak);
