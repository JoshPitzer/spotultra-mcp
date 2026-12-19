import { readFileSync } from "node:fs";

export const tools = JSON.parse(readFileSync(new URL("../../config/tools.json", import.meta.url), "utf8")).tools;
export const errors = JSON.parse(readFileSync(new URL("../../config/shared/errors.json", import.meta.url), "utf8"));
export { layoutConfig as layout } from "../../dist/src/layout/config.js";
export { workConfig as work } from "../../dist/src/work/config.js";
export const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
export const sleep = async () => {};
