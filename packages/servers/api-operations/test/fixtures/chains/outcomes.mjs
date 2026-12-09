export function completed(body, extra = {}) {
  return { status: "completed", sent: true, http_status: 200, body, complete: true, ...extra };
}
