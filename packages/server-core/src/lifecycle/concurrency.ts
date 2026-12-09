import { contractsConfig } from "../contracts/config.js";
import type { EtagConcurrencyPolicy } from "../contracts/index.js";
import { LOCATIONS } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { isObject } from "../shared/json.js";
import { lifecycleConfig } from "./config.js";
import type { ConcurrencyInput, LifecycleRequest, LifecycleResponse } from "./types.js";
import { active } from "./timing.js";
import { boundedText, lifecycleKinds } from "./support.js";
import { header, withBody } from "./headers.js";
import { LifecycleError } from "./errors.js";
import { readPath, setPath } from "./paths.js";
import { linkedValues, requireLinkedRead } from "./bindings.js";

const { errors } = lifecycleConfig;
const etagSources = contractsConfig.grammar.concurrency.etag_sources as { readonly [K in EtagConcurrencyPolicy["read"]["etag"]["source"]]: K };

export interface AppliedEtag {
  readonly etag: string;
  readonly plane: string;
  readonly spotultraId: string;
}

export interface AbsentRead {
  readonly status: number;
  readonly errorCode: string;
  readonly plane: string;
  readonly spotultraId: string;
}

export interface ConcurrencyResult {
  readonly request: LifecycleRequest;
  readonly requests: number;
  readonly read_contract_digest?: string;
  readonly applied?: AppliedEtag;
  readonly absent?: AbsentRead;
}

function absentRead(input: ConcurrencyInput, contract: ConcurrencyInput["contract"], response: LifecycleResponse): AbsentRead | undefined {
  const declared = contract.absentResponses?.find((candidate) => candidate.status === response.status);
  if (declared === undefined) return undefined;
  const code = input.error_codes(response).find((carried) => declared.errorCodes.includes(carried));
  if (code === undefined) return undefined;
  return { status: response.status, errorCode: code, plane: contract.plane, spotultraId: contract.spotultraId };
}

export async function applyConcurrency(input: ConcurrencyInput): Promise<ConcurrencyResult> {
  const policy = input.contract.concurrency;
  if (policy == null) return { request: input.request, requests: 0 };
  const operation = await input.resolve(policy.read.plane, policy.read.spotultraId);
  requireLinkedRead(operation.contract);
  if (input.expected_read_digest !== undefined && input.expected_read_digest !== operation.digest) throw new LifecycleError(shared.codes.linked_contract_changed);
  const values = linkedValues(input.values, policy.read.bindings);
  const request = await input.compose(operation, values);
  if (request.method !== shared.http.methods.get) throw new LifecycleError(errors.invalid_linked_read_contract);
  active(input.signal);
  const response = await input.dispatch(request, input.signal);
  active(input.signal);
  const digest = operation.digest === undefined ? {} : { read_contract_digest: operation.digest };
  const absent = absentRead(input, operation.contract, response);
  if (absent !== undefined) return { request: input.request, requests: 1, absent, ...digest };
  if (!operation.contract.responseVariants.some((candidate) => candidate.status === response.status && candidate.lifecycle.kind === lifecycleKinds.terminal)) throw new LifecycleError(errors.precondition_read_refused);
  const etag = policy.read.etag.source === etagSources.header ? header(response, policy.read.etag.name) : readPath(response.body, policy.read.etag.path).value;
  if (!boundedText(etag, input.limits.max_etag_bytes ?? input.limits.max_continuation_token_bytes)) throw new LifecycleError(errors.etag_unavailable);
  let next: LifecycleRequest;
  if (policy.apply.location === LOCATIONS.header) {
    if (Object.keys(input.request.headers).some((name) => name.toLowerCase() === policy.apply.name.toLowerCase())) throw new LifecycleError(errors.etag_override_refused);
    next = { ...input.request, headers: { ...input.request.headers, [policy.apply.name]: etag } };
  } else {
    if (typeof input.request.body !== "string") throw new LifecycleError(errors.etag_body_invalid);
    let body: unknown;
    try { body = JSON.parse(input.request.body); } catch { throw new LifecycleError(errors.etag_body_invalid); }
    if (!isObject(body) || !setPath(body, policy.apply.name, etag)) throw new LifecycleError(errors.etag_body_invalid);
    next = withBody(input.request, JSON.stringify(body));
  }
  const applied = { etag, plane: operation.contract.plane, spotultraId: operation.contract.spotultraId };
  return { request: next, requests: 1, applied, ...digest };
}
