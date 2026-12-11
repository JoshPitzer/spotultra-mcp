import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createCliServer } from "../dist/src/server/index.js";
import { serverConfig } from "../dist/src/server/config.js";
import { checkOperations } from "../dist/src/operations/table.js";
import { errors } from "./support/config.mjs";

const configured = JSON.parse(readFileSync(new URL("../config/operations/operations.json", import.meta.url), "utf8")).operations;
const all = Object.values(configured).flatMap((columns) => Object.values(columns));

function catalog(change = () => ({})) {
  return { entry: (id) => { const found = all.find((entry) => entry.id === id); if (!found) throw new Error(id); return { id, provider: id.split("/")[0], reference_id: id.split("/")[1], contract_sha256: "x", operation: found.name, path: found.path, ...change(id) }; } };
}

test("every configured operation is checked by its name and its path, and an administrator's path is refused", () => {
  assert.equal(checkOperations(catalog()).size, all.length);
  assert.throws(() => checkOperations(catalog((id) => id === "fabric/113" ? { operation: "Workspaces_GetWorkspace", path: "/v1/admin/workspaces/{workspaceId}" } : {})), { code: errors.operation_mismatch.code });
  assert.throws(() => checkOperations(catalog((id) => id === "power-bi/164" ? { operation: "Other" } : {})), (error) => error.code === errors.operation_mismatch.code && error.message.includes("power-bi/164"));
});

test("server creation rejects unmatched start tools, handlers and status tools before using the runtime", (t) => {
  const tools = serverConfig.tools;
  const original = [...tools];
  t.after(() => tools.splice(0, tools.length, ...original));
  const started = tools.find((tool) => tool.status_tool !== undefined);
  const configurations = [
    [...original, { ...started, key: "unhandled_start" }],
    original.filter((tool) => tool.key !== started.key),
    original.map((tool) => tool.key === started.key ? { ...tool, status_tool: "unconfigured_status" } : tool),
  ];
  for (const configured of configurations) {
    tools.splice(0, tools.length, ...configured);
    assert.throws(() => createCliServer(undefined), { code: errors.tools_unmatched.code });
  }
});
