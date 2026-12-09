export { json } from "../../../../../test/support/http-response.mjs";

export const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
export const signal = new AbortController().signal;
export const sleep = async () => {};
