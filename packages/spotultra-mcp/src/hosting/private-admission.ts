import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { RuntimeSettings } from "../configuration/types.js";
import { hostingConfig } from "./config.js";

const { errors, http } = hostingConfig;

export interface Refusal {
  readonly code: string;
  readonly message: string;
}

export interface HostWire {
  readonly admitted_hosts: readonly string[];
  readonly endpoint: string;
  readonly authorization_header: string;
  readonly authorization_prefix: string;
}

export interface PrivateHostRejection {
  readonly status: number;
  readonly refusal: Refusal;
  readonly headers?: Readonly<Record<string, string>>;
}

function sameCredential(value: string | undefined, expected: string): boolean {
  if (value === undefined || value.length !== expected.length) return false;
  const supplied = Buffer.from(value);
  const required = Buffer.from(expected);
  return supplied.byteLength === required.byteLength && timingSafeEqual(supplied, required);
}

export function headerCount(request: IncomingMessage, name: string): number {
  let count = 0;
  for (let index = 0; index < request.rawHeaders.length; index += http.raw_header_step) {
    if (request.rawHeaders[index]?.toLowerCase() === name) count += 1;
  }
  return count;
}

export function admitPrivateRequest(request: IncomingMessage, input: {
  readonly credential: string;
}, endpoint: string, settings: RuntimeSettings["authored_host"], wire: HostWire): PrivateHostRejection | undefined {
  const url = new URL(endpoint);
  const supplied = request.headers[wire.authorization_header];
  if (request.headers.host !== url.host || headerCount(request, http.headers.host) !== 1 || request.url !== settings.path
    || request.headers.origin !== undefined || headerCount(request, wire.authorization_header) !== 1
    || !sameCredential(typeof supplied === "string" ? supplied : undefined, wire.authorization_prefix + input.credential)) {
    return { status: http.statuses.denied, refusal: errors.refusals.denied };
  }
  if (request.method !== http.method) {
    return { status: http.statuses.method_not_allowed, refusal: errors.refusals.method_not_allowed, headers: { [http.headers.allow]: http.method } };
  }
  return undefined;
}
