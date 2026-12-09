export function corpusReader(file, document) {
  return async (path) => {
    if (path !== file || document === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return typeof document === "string" ? document : JSON.stringify(document);
  };
}
