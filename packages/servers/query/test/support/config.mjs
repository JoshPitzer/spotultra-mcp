import { readFileSync } from "node:fs";

const read = (path) => JSON.parse(readFileSync(new URL(`../../config/${path}`, import.meta.url), "utf8"));

export const errors = read("shared/errors.json");
export const forms = read("server/forms.json");
export const { offered } = read("languages/checks.json");
export const outcomes = read("running/outcomes.json");
export const view = read("results/view.json");
export const [tool] = read("tools.json").tools;
export const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
export const ids = { workspace: "22222222-2222-4222-8222-222222222222", resource: "33333333-3333-4333-8333-333333333333" };
