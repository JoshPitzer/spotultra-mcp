import { requireSafeControlPath } from "../controls/paths.js";
import type { OperationMethod, PaginationDeclaration } from "../model/types.js";
import { fail } from "../validation/errors.js";
import { ARRAY_SUFFIX } from "../../shared/addresses.js";
import { CLOSED_KEYS, KEYS } from "../schema/vocabulary.js";
import { optionalString, requireClosedKeys, requireString } from "../validation/json.js";

export function loadPagination(obj: object, method: OperationMethod): PaginationDeclaration {
  requireClosedKeys(obj, CLOSED_KEYS.pagination);
  const collectionPath = requireSafeControlPath(requireString(obj, KEYS.collection_path));
  const uri = optionalString(obj, KEYS.continuation_uri_path);
  const token = optionalString(obj, KEYS.continuation_token_path);
  const query = optionalString(obj, KEYS.token_query_parameter);
  const body = optionalString(obj, KEYS.token_body_member);
  const continuationMode = optionalString(obj, KEYS.continuation_mode);
  const tokenTransform = optionalString(obj, KEYS.token_transform);
  if (uri === undefined && token === undefined) {
    fail();
  }
  if (method === "GET") {
    if (
      body !== undefined ||
      query !== undefined && token === undefined ||
      token !== undefined && query === undefined && uri === undefined
    ) {
      fail();
    }
  }
  if (method === "POST" && ((query === undefined) === (body === undefined) || uri !== undefined && body !== undefined)) {
    fail();
  }
  const tokenBodyMember = body === undefined ? undefined : requireSafeControlPath(body);
  if (tokenBodyMember?.includes(ARRAY_SUFFIX) === true) {fail();}
  if (
    (continuationMode === undefined) !== (tokenTransform === undefined) ||
    continuationMode !== undefined && (
      continuationMode !== "token_only" ||
      tokenTransform !== "url_decode_then_single_quote" ||
      method !== "GET" ||
      token === undefined ||
      query === undefined ||
      body !== undefined
    )
  ) {
    fail();
  }
  return Object.freeze({
    collectionPath,
    ...(uri === undefined ? {} : { continuationUriPath: requireSafeControlPath(uri) }),
    ...(token === undefined ? {} : { continuationTokenPath: requireSafeControlPath(token) }),
    ...(query === undefined ? {} : { tokenQueryParameter: requireSafeControlPath(query) }),
    ...(tokenBodyMember === undefined ? {} : { tokenBodyMember }),
    ...(continuationMode === undefined ? {} : {
      continuationMode: "token_only" as const,
      tokenTransform: "url_decode_then_single_quote" as const,
    }),
  });
}
