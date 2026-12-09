import type { ContractValidationContext } from "../validation/options.js";
import { requireSafeControlPath } from "../controls/paths.js";
import type { OperationMethod, PaginationDeclaration } from "../model/types.js";
import { fail } from "../validation/errors.js";
import { ARRAY_SUFFIX } from "../../shared/addresses.js";
import { shared } from "../../shared/config.js";
import { lifecycleConfig } from "./config.js";
import { CLOSED_KEYS, KEYS } from "../schema/vocabulary.js";
import { optionalString, requireClosedKeys, requireString } from "../validation/json.js";

const PAGINATION = lifecycleConfig.grammar.pagination;

const METHODS = shared.http.methods;

export function loadPagination(context: ContractValidationContext, obj: object, method: OperationMethod): PaginationDeclaration {
  requireClosedKeys(obj, CLOSED_KEYS.pagination);
  const collectionPath = requireSafeControlPath(context, requireString(obj, KEYS.collection_path));
  const uri = optionalString(obj, KEYS.continuation_uri_path);
  const token = optionalString(obj, KEYS.continuation_token_path);
  const query = optionalString(obj, KEYS.token_query_parameter);
  const body = optionalString(obj, KEYS.token_body_member);
  const continuationMode = optionalString(obj, KEYS.continuation_mode);
  const tokenTransform = optionalString(obj, KEYS.token_transform);
  if (uri === undefined && token === undefined) {
    fail();
  }
  if (method === METHODS.get) {
    if (
      body !== undefined ||
      query !== undefined && token === undefined ||
      token !== undefined && query === undefined && uri === undefined
    ) {
      fail();
    }
  }
  if (method === METHODS.post && ((query === undefined) === (body === undefined) || uri !== undefined && body !== undefined)) {
    fail();
  }
  const tokenBodyMember = body === undefined ? undefined : requireSafeControlPath(context, body);
  if (tokenBodyMember?.includes(ARRAY_SUFFIX) === true) {fail();}
  if (
    (continuationMode === undefined) !== (tokenTransform === undefined) ||
    continuationMode !== undefined && (
      continuationMode !== PAGINATION.continuation_mode ||
      tokenTransform !== PAGINATION.token_transform ||
      method !== METHODS.get ||
      token === undefined ||
      query === undefined ||
      body !== undefined
    )
  ) {
    fail();
  }
  return Object.freeze({
    collectionPath,
    ...(uri === undefined ? {} : { continuationUriPath: requireSafeControlPath(context, uri) }),
    ...(token === undefined ? {} : { continuationTokenPath: requireSafeControlPath(context, token) }),
    ...(query === undefined ? {} : { tokenQueryParameter: requireSafeControlPath(context, query) }),
    ...(tokenBodyMember === undefined ? {} : { tokenBodyMember }),
    ...(continuationMode === undefined ? {} : {
      continuationMode: PAGINATION.continuation_mode as NonNullable<PaginationDeclaration["continuationMode"]>,
      tokenTransform: PAGINATION.token_transform as NonNullable<PaginationDeclaration["tokenTransform"]>,
    }),
  });
}
