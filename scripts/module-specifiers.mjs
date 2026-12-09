export function walkModuleSpecifiers(source, onReference) {
  function inspect(node) {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const child of node) inspect(child); return; }
    let specifier;
    let dynamic = false;
    if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression", "TSImportType"].includes(node.type) && node.source?.type === "StringLiteral") specifier = node.source.value;
    if (node.type === "TSExternalModuleReference" && node.expression.type === "StringLiteral") specifier = node.expression.value;
    if (node.type === "ImportExpression" && node.source?.type !== "StringLiteral") dynamic = true;
    if (node.type === "CallExpression" && (node.callee.type === "Import" || (node.callee.type === "Identifier" && node.callee.name === "require"))) {
      if (node.arguments.length !== 1 || node.arguments[0].type !== "StringLiteral") dynamic = true;
      else specifier = node.arguments[0].value;
    }
    if (specifier !== undefined || dynamic) onReference({ specifier, dynamic });
    for (const value of Object.values(node)) if (value && typeof value === "object") inspect(value);
  }
  inspect(source);
}
