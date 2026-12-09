import { shared } from "../shared/config.js";
import type { LifecycleRequest, LifecycleResponse } from "./types.js";

export function header(response: LifecycleResponse, name: string): string | undefined {
  const selected = Object.entries(response.headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return selected?.[1];
}

export function withBody(request: LifecycleRequest, body: string): LifecycleRequest {
  const lengthHeader = shared.http.headers.content_length;
  const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => name.toLowerCase() !== lengthHeader));
  headers[lengthHeader] = String(Buffer.byteLength(body));
  return { ...request, headers, body };
}
