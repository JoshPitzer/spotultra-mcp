export const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
export const signal = new AbortController().signal;
export const sleep = async () => {};

export function json(body, status = 200, headers = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers } });
}
