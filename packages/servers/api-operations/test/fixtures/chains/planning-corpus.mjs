import { createHash } from "node:crypto";
import { parentReaders } from "../../../dist/src/planning/index.js";
import { planningForm } from "../../support/planning-form.mjs";
import { documentOf, enums, operationIds, operations } from "./catalog.mjs";

function slotKey(name) {
  const [section, path] = name.split(":");
  const location = { path_parameters: "path", query_parameters: "query", header_parameters: "header", body: "body" }[section];
  return `${location}:${path.split(/[.[]/u)[0]}`;
}

export const noKin = Object.freeze({ status: "absent", count: 0, reads: () => [] });

export function planningCorpus({ status = "available", kin = noKin, documents = {}, deprecated = {}, deprecatedInputs = {} } = {}) {
  const loaded = new Map(operationIds.map((id) => {
    const document = documents[id] ?? documentOf(id);
    return [id, { id, file: `${id}/value-source.json`, sha256: createHash("sha256").update(JSON.stringify(document)).digest("hex"), document }];
  }));
  const index = parentReaders(operationIds.map((id) => ({ id, path: operations[id].path, method: operations[id].effect === "read" ? "GET" : "POST", effect: operations[id].effect })), (id) => loaded.get(id));
  return {
    readers: (source) => index.readers(source),
    layer: { status, failures: [], rules_sha256: "r".repeat(64), rules_file: "value-source-rules.json", ...(status === "unavailable" ? { code: "value_sources_unavailable", reason: "no rules" } : {}), operation: (id) => loaded.get(id) },
    operation(id) {
      const entry = operations[id];
      if (!entry) return undefined;
      const [plane, reference_id] = id.split("/");
      return { id, plane, reference_id, path: entry.path, name: entry.name, effect: entry.effect, contract_sha256: "c".repeat(64) };
    },
    kin,
    async rehearse() { return undefined; },
    valueSource: (id) => loaded.get(id),
    results(producer) {
      const found = [];
      for (const entry of loaded.values()) {
        for (const item of entry.document.members) {
          const state = item.source?.state;
          if (item.source?.produced_by === producer && state?.result && !found.some((result) => result.result_operation === state.result.operation)) {
            found.push({ result_operation: state.result.operation, result_context: state.result.context });
          }
        }
      }
      return found;
    },
    async enumValues(ref) { return [...enums[ref] ?? [], ...(deprecated[ref] ?? []).map((entry) => entry.value)]; },
    async enumChoices(ref) { return { values: enums[ref] ?? [], ...(deprecated[ref] === undefined ? {} : { deprecated_values: deprecated[ref] }) }; },
    async form(id) {
      const keys = new Set(operations[id].slots ?? operations[id].members.map((entry) => slotKey(entry.member)));
      return planningForm({ slot_keys: keys, selectable: ["response:value[].id", "response:value[].displayName"], standIn: (member) => `stand-in:${member}`, deprecated: (member) => deprecatedInputs[id]?.[member] });
    },
  };
}
