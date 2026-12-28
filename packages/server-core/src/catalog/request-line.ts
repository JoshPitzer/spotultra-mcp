import { selectsPlainRequest } from "../contracts/schema/selector.js";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { interleave } from "../shared/interleave.js";
import type { JsonObject } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import { catalogConfig } from "./config.js";
import { filterCatalog } from "./search.js";
import type { CatalogEntry } from "./types.js";

const { errors, replies, search } = catalogConfig;
const names = replies.choice;
const requestLine = pattern(search.request_line);

function choice(entry: CatalogEntry): JsonObject {
  const marker = entry.retired ?? entry.deprecated;
  return {
    [names.id]: entry.id, [names.operation]: entry.operation, [names.description]: entry.summary,
    ...(entry.selector === undefined ? {} : { [names.selector]: entry.selector }),
    ...(marker === undefined ? {} : { [names.says]: marker.message }),
  };
}

function choices(entries: readonly CatalogEntry[]): JsonObject {
  return { [replies.operations]: entries.map(choice) };
}

export function resolveReference(entries: readonly CatalogEntry[], reference: string): string {
  const [, method, path] = requestLine.exec(reference) ?? [];
  if (method === undefined || path === undefined) return reference;
  const matches = filterCatalog(entries, { method, path });
  if (matches.length === 0) throw new ApiOperationsError(shared.codes.operation_not_found, interleave(errors.request_not_found.message_parts, [reference]));
  const current = matches.filter((entry) => entry.retired === undefined && entry.deprecated === undefined);
  const plain = current.filter((entry) => selectsPlainRequest(entry.selector));
  const [only, ...others] = plain.length === 1 ? plain : current;
  if (only === undefined) throw new ApiOperationsError(errors.request_not_current.code, interleave(errors.request_not_current.message_parts, [reference]), choices(matches));
  if (others.length > 0) throw new ApiOperationsError(errors.request_ambiguous.code, interleave(errors.request_ambiguous.message_parts, [reference]), choices(current));
  return only.id;
}
