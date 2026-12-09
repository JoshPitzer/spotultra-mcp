export function json(body, status = 200, headers = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers } });
}
