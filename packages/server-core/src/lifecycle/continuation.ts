import { contractsConfig } from "../contracts/config.js";
import type { PaginationDeclaration, LoadedOperationContract } from "../contracts/index.js";
import { pattern } from "../shared/pattern.js";
import { shared } from "../shared/config.js";
import { isObject } from "../shared/json.js";
import { lifecycleConfig } from "./config.js";
import type { LifecycleLimits, LifecycleRequest } from "./types.js";
import { boundedText } from "./support.js";
import { cleanHttps } from "./urls.js";
import { LifecycleError } from "./errors.js";
import { readPath, setPath } from "./paths.js";
import { withBody } from "./headers.js";

const { continuation, errors, patterns } = lifecycleConfig;
const quotedTokenForbidden = pattern(patterns.quoted_token_forbidden);
const paging = contractsConfig.grammar.pagination;

export interface ContinuationControls {
  readonly uri: string | null;
  readonly token: string | null;
}

function control(body: unknown, path: string | undefined, maximum?: number): string | null {
  if (path === undefined) return null;
  const member = readPath(body, path);
  if (!member.present || member.value === null || member.value === "") return null;
  if (!boundedText(member.value, maximum)) throw new LifecycleError(errors.invalid_continuation_control);
  return member.value;
}

export function continuationControls(body: unknown, declaration: PaginationDeclaration, limits: LifecycleLimits): ContinuationControls {
  return {
    uri: control(body, declaration.continuationUriPath, limits.max_continuation_uri_bytes),
    token: control(body, declaration.continuationTokenPath, limits.max_continuation_token_bytes),
  };
}

function admittedUri(value: string, original: URL, contract: LoadedOperationContract, declaration: PaginationDeclaration, limits: LifecycleLimits): string {
  const target = cleanHttps(value, limits.max_continuation_uri_bytes);
  if (target.origin !== original.origin || target.pathname !== original.pathname) throw new LifecycleError(errors.cross_operation_continuation);
  const queryNames = new Set(contract.queryParameters?.members.map((member) => member.name) ?? []);
  const seen = new Set<string>();
  const entries = target.searchParams;
  if (!entries.size || entries.size > limits.max_continuation_query_names) throw new LifecycleError(errors.invalid_continuation_query);
  for (const [name, query] of entries) {
    if (!boundedText(name, limits.max_continuation_query_name_bytes) || !boundedText(query, limits.max_continuation_token_bytes) || seen.has(name)) throw new LifecycleError(errors.invalid_continuation_query);
    if (declaration.tokenQueryParameter !== undefined && name !== declaration.tokenQueryParameter && !queryNames.has(name)) throw new LifecycleError(errors.undeclared_continuation_query);
    seen.add(name);
  }
  if (declaration.tokenQueryParameter !== undefined && !seen.has(declaration.tokenQueryParameter)) throw new LifecycleError(errors.continuation_token_missing);
  return target.href;
}

function transformedToken(value: string, declaration: PaginationDeclaration, limits: LifecycleLimits): string {
  if (declaration.tokenTransform !== paging.token_transform) return value;
  let decoded: string;
  try { decoded = decodeURIComponent(value.replaceAll(continuation.form_encoded_space, continuation.decoded_space)); } catch { throw new LifecycleError(errors.invalid_continuation_token); }
  const quoted = continuation.token_quote + decoded + continuation.token_quote;
  if (!decoded || decoded.trim() !== decoded || quotedTokenForbidden.test(decoded) || (limits.max_continuation_token_bytes !== undefined && Buffer.byteLength(quoted) > limits.max_continuation_token_bytes)) throw new LifecycleError(errors.invalid_continuation_token);
  return quoted;
}

export function nextPageRequest(controls: ContinuationControls, contract: LoadedOperationContract, declaration: PaginationDeclaration, original: LifecycleRequest, limits: LifecycleLimits, tokenOnlyBody = false): LifecycleRequest | null {
  const initial = new URL(original.url);
  let advisory: unknown;
  if (declaration.continuationMode !== paging.continuation_mode && controls.uri !== null) {
    try {
      if (declaration.tokenBodyMember !== undefined) throw new LifecycleError(errors.unexpected_continuation_uri);
      return { ...original, url: admittedUri(controls.uri, initial, contract, declaration, limits) };
    } catch (error) { advisory = error; }
  }
  if (controls.token === null) {
    if (advisory !== undefined) throw advisory;
    if (declaration.continuationMode === paging.continuation_mode && controls.uri !== null) throw new LifecycleError(errors.continuation_token_missing);
    return null;
  }
  if (declaration.tokenQueryParameter !== undefined) {
    const next = new URL(original.url);
    if (declaration.continuationMode === paging.continuation_mode) {
      if (declaration.tokenTransform !== paging.token_transform) throw new LifecycleError(errors.invalid_continuation_transform);
      next.search = "";
    }
    next.searchParams.set(declaration.tokenQueryParameter, transformedToken(controls.token, declaration, limits));
    return { ...original, url: admittedUri(next.href, initial, contract, declaration, limits) };
  }
  if (declaration.tokenBodyMember === undefined || original.method !== shared.http.methods.post || typeof original.body !== "string") throw advisory ?? new LifecycleError(errors.continuation_binding_missing);
  let body: unknown;
  try { body = tokenOnlyBody ? {} : JSON.parse(original.body); } catch { throw new LifecycleError(errors.invalid_continuation_body); }
  if (!isObject(body) || !setPath(body, declaration.tokenBodyMember, controls.token)) throw new LifecycleError(errors.invalid_continuation_body);
  return withBody(original, JSON.stringify(body));
}
