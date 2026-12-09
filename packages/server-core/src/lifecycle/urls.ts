import { pattern } from "../shared/pattern.js";
import { shared } from "../shared/config.js";
import { lifecycleConfig } from "./config.js";
import { LifecycleError } from "./errors.js";
import type { LifecycleLimits } from "./types.js";

const { errors, patterns, url } = lifecycleConfig;
const unsafeUrlCharacters = pattern(shared.patterns.unsafe_url_characters);
const incompletePercentEscape = pattern(patterns.incomplete_percent_escape);
const absoluteUrl = pattern(patterns.absolute_url);
const httpsUrl = pattern(patterns.https_url);
const authorityEnd = pattern(patterns.authority_end);
const authority = pattern(patterns.authority);
const queryOrFragment = pattern(patterns.query_or_fragment);
const unsafePathSegment = pattern(patterns.unsafe_path_segment);

export function trackingUrl(value: string, limits: LifecycleLimits, base?: string): URL {
  return cleanHttps(value, limits.max_tracking_uri_bytes ?? limits.max_continuation_uri_bytes, base);
}

export function cleanHttps(value: string, maxBytes?: number, base?: string): URL {
  const unsafe = (): LifecycleError => new LifecycleError(errors.unsafe_lifecycle_url);
  if (!value || value.trim() !== value || (maxBytes !== undefined && Buffer.byteLength(value) > maxBytes) || unsafeUrlCharacters.test(value) || incompletePercentEscape.test(value)) throw unsafe();
  const absolute = absoluteUrl.test(value);
  if (absolute && !httpsUrl.test(value)) throw unsafe();
  if (!absolute && (base === undefined || !value.startsWith(shared.paths.separator) || value.startsWith(shared.paths.network_prefix))) throw unsafe();
  const afterScheme = absolute ? value.slice(value.indexOf(url.authority_marker) + url.authority_marker.length) : "";
  const host = absolute ? afterScheme.split(authorityEnd, 1)[0] ?? "" : "";
  if (absolute && host.includes(url.port_separator)) throw unsafe();
  const rawPath = absolute ? afterScheme.replace(authority, "") : value;
  for (const segment of rawPath.split(queryOrFragment, 1)[0]?.split(shared.paths.separator) ?? []) {
    let decoded: string;
    try { decoded = decodeURIComponent(segment); } catch { throw unsafe(); }
    if (decoded === shared.paths.current_segment || decoded === shared.paths.parent_segment || unsafePathSegment.test(decoded)) throw unsafe();
  }
  let result: URL;
  try { result = new URL(value, base); } catch { throw unsafe(); }
  if (result.protocol !== shared.http.scheme || result.username || result.password || result.hash || result.port) throw unsafe();
  return result;
}
