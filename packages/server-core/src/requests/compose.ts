import { isPlainJsonObject, readOwnDataValue } from "../contracts/index.js";
import { LOCATIONS } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { composeBody } from "./body.js";
import { requestsConfig } from "./config.js";
import { scalarText } from "./json.js";
import { requestOrigin } from "./origin.js";
import { resolveRequestSlots } from "./slots.js";
import { RequestCompositionError, type ComposeRequestInput, type ComposedOperationRequest, type RequestSlot } from "./types.js";
import { placeholderCount, placeholderRefused, withSqlTokenSets } from "./sql-token.js";
import { requestValues } from "./values.js";

const { path: pathText, query: queryText, headers: headerText, policy } = requestsConfig.wire;
const outgoingHeaders = shared.http.outgoing_headers;
const errors = requestsConfig.errors;
const textEncoding = shared.text.encoding as BufferEncoding;
const controlCharacters = pattern(shared.patterns.control_characters);
const unresolvedPlaceholder = pattern(pathText.unresolved_placeholder);
const headerName = pattern(headerText.name_pattern);
const headerValueForbidden = pattern(headerText.value_forbidden);

function malformed(code: string, key: string, path: string): RequestCompositionError {
  return new RequestCompositionError(code, [{ key, path, code: requestsConfig.violations.codes.malformed_value }]);
}

function isDotSegment(text: string): boolean {
  return text === shared.paths.current_segment || text === shared.paths.parent_segment;
}

export function composeRequest(input: ComposeRequestInput): ComposedOperationRequest {
  const slots = resolveRequestSlots(input.contract, input.enums, input.raw, input.fixed_query);
  const values = requestValues({ ...input, values: withSqlTokenSets(input.contract, input.values) }, slots);
  let path = input.contract.path;
  const query: [string, string][] = [];
  const headers = Object.create(null) as Record<string, string>;
  const headerNames = new Set<string>();
  function addHeader(slot: RequestSlot, name: string, value: string): void {
    const canonical = name.toLowerCase();
    if (!headerName.test(name) || headerValueForbidden.test(value) || headerNames.has(canonical)) throw malformed(errors.header_invalid, slot.key, slot.name);
    headerNames.add(canonical);
    headers[name] = value;
  }
  for (const slot of slots) {
    const found = readOwnDataValue(values, slot.key);
    if (!found.present) continue;
    if (slot.location === LOCATIONS.path) {
      const text = scalarText(found.value);
      const segments = input.contract.transport?.path_encoding?.[slot.name] === policy.path_encoding.segments;
      if (isDotSegment(text) || controlCharacters.test(text)) throw malformed(errors.path_invalid, slot.key, slot.name);
      if (segments && (text.includes(pathText.forbidden_text) || controlCharacters.test(text) || text.split(shared.paths.separator).some((part) => isDotSegment(part) || !part && text.length > 0))) throw malformed(errors.path_invalid, slot.key, slot.name);
      path = path.replaceAll(pathText.placeholder_open + slot.name + pathText.placeholder_close, segments ? text.split(shared.paths.separator).map(encodeURIComponent).join(shared.paths.separator) : encodeURIComponent(text));
    } else if (slot.location === LOCATIONS.query) {
      if (Array.isArray(found.value)) {
        const serialization = input.contract.transport?.query_serialization?.[slot.name];
        if (!serialization) throw new RequestCompositionError(errors.query_policy_required);
        if (serialization === policy.query_serialization.repeat) for (const member of found.value) query.push([slot.name, scalarText(member)]);
        else query.push([slot.name, found.value.map(scalarText).join(queryText.list_separator)]);
      } else query.push([slot.name, scalarText(found.value)]);
    }
    else if (slot.location === LOCATIONS.header) {
      if (slot.descriptor.metadata_header) {
        if (!isPlainJsonObject(found.value)) throw malformed(errors.header_invalid, slot.key, slot.name);
        for (const [name, text] of Object.entries(found.value)) {
          if (typeof text !== "string") throw malformed(errors.header_invalid, slot.key, slot.name);
          addHeader(slot, slot.name + headerText.metadata_separator + name, text);
        }
      } else addHeader(slot, slot.name, scalarText(found.value));
    }
  }
  if (unresolvedPlaceholder.test(path) || path.includes(pathText.forbidden_text) || !path.startsWith(shared.paths.separator)) throw new RequestCompositionError(errors.path_invalid);
  const base = requestOrigin(input.contract, slots, values);
  const url = new URL(path, base);
  if (base.origin !== url.origin || url.username || url.password || url.hash) throw new RequestCompositionError(errors.origin_invalid);
  const grouped = new Map<string, string[]>();
  for (const [key, value] of query) grouped.set(key, [...(grouped.get(key) ?? []), value]);
  for (const [key, entries] of grouped) {
    const existing = url.searchParams.getAll(key);
    if (existing.length && (existing.length !== entries.length || existing.some((value, index) => value !== entries[index]))) throw new RequestCompositionError(errors.query_invalid);
    if (!existing.length) for (const value of entries) url.searchParams.append(key, value);
  }
  if (placeholderCount(url.href) > 0 || Object.values(headers).some((value) => placeholderCount(value) > 0)) placeholderRefused();
  const body = composeBody(input, slots, values);
  if (body.content_type) {
    const existingName = Object.keys(headers).find((key) => key.toLowerCase() === shared.http.headers.content_type);
    if (existingName && headers[existingName] !== body.content_type) throw new RequestCompositionError(errors.content_type_invalid);
    if (!existingName) headers[outgoingHeaders.content_type] = body.content_type;
  }
  if (body.wire !== undefined) headers[outgoingHeaders.content_length] = String(typeof body.wire === "string" ? Buffer.byteLength(body.wire, textEncoding) : body.wire.byteLength);
  else if (input.contract.transport?.zero_content_length) headers[outgoingHeaders.content_length] = String(0);
  return {
    method: input.contract.method, url: url.href, headers: Object.freeze(headers),
    ...(body.wire === undefined ? {} : { body: body.wire }),
    display: { method: input.contract.method, url: url.href, headers: Object.freeze(body.sql_token === undefined ? { ...headers } : Object.fromEntries(Object.entries(headers).filter(([name]) => name !== outgoingHeaders.content_length))), body: body.preview },
    bound_values: Object.freeze(values), slots,
    ...(body.sql_token === undefined ? {} : { sql_token: body.sql_token }),
  };
}
