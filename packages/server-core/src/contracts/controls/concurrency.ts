import type { ContractValidationContext } from "../validation/options.js";
import { requireSafeControlPath } from "./paths.js";
import { loadBindings, readIdentityReference } from "./bindings.js";
import type { EtagConcurrencyPolicy, OperationMethod, Plane } from "../model/types.js";
import { LOCATIONS } from "../../shared/addresses.js";
import { shared } from "../../shared/config.js";
import { controlsConfig } from "./config.js";
import { CLOSED_KEYS, KEYS, PATTERNS } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isNonblankString, isPlainJsonObject, readOwnDataValue, requireClosedKeys, requireString, utf8Bytes } from "../validation/json.js";

const CONCURRENCY = controlsConfig.grammar.concurrency;

export function loadConcurrency(context: ContractValidationContext, obj: object, contractPlane: Plane, contractId: string, method: OperationMethod): EtagConcurrencyPolicy {
  requireClosedKeys(obj, CLOSED_KEYS.concurrency);
  if (requireString(obj, KEYS.kind) !== CONCURRENCY.kind || method === shared.http.methods.get) {
    fail();
  }
  const readRaw = readOwnDataValue(obj, KEYS.read);
  const applyRaw = readOwnDataValue(obj, KEYS.apply);
  if (!readRaw.present || !applyRaw.present || !isPlainJsonObject(readRaw.value) || !isPlainJsonObject(applyRaw.value)) {
    fail();
  }
  const read = readRaw.value;
  requireClosedKeys(read, CLOSED_KEYS.concurrency_read);
  const identity = readIdentityReference(read);
  if (identity.plane === contractPlane && identity.spotultraId === contractId) {
    fail();
  }
  const bindings = loadBindings(context, readOwnDataValue(read, KEYS.bindings).value, false);
  const etagRaw = readOwnDataValue(read, KEYS.etag);
  if (!etagRaw.present || !isPlainJsonObject(etagRaw.value)) {
    fail();
  }
  const etag = etagRaw.value;
  requireClosedKeys(etag, CLOSED_KEYS.etag);
  const source = requireString(etag, KEYS.source);
  let extraction: EtagConcurrencyPolicy["read"]["etag"];
  if (source === CONCURRENCY.etag_sources.header) {
    if (readOwnDataValue(etag, KEYS.path).present) {
      fail();
    }
    const name = requireString(etag, KEYS.name);
    if (!PATTERNS.control_header_name.test(name) || utf8Bytes(name) > context.limits.maxHeaderNameBytes) {
      fail();
    }
    extraction = Object.freeze({ source, name }) as EtagConcurrencyPolicy["read"]["etag"];
  } else if (source === CONCURRENCY.etag_sources.response) {
    if (readOwnDataValue(etag, KEYS.name).present) {
      fail();
    }
    extraction = Object.freeze({ source, path: requireSafeControlPath(context, requireString(etag, KEYS.path), LOCATIONS.response) }) as EtagConcurrencyPolicy["read"]["etag"];
  } else {
    fail();
  }
  requireClosedKeys(applyRaw.value, CLOSED_KEYS.concurrency_apply);
  const location = requireString(applyRaw.value, KEYS.location);
  const name = requireString(applyRaw.value, KEYS.name);
  if ((location !== LOCATIONS.header && location !== LOCATIONS.body) || !isNonblankString(name) || utf8Bytes(name) > context.limits.maxNameBytes) {
    fail();
  }
  if (location === LOCATIONS.header && !PATTERNS.control_header_name.test(name) || utf8Bytes(name) > context.limits.maxHeaderNameBytes) {
    fail();
  }
  if (location === LOCATIONS.body) {
    requireSafeControlPath(context, name);
  }
  return Object.freeze({
    kind: CONCURRENCY.kind as EtagConcurrencyPolicy["kind"],
    read: Object.freeze({ ...identity, bindings, etag: extraction }),
    apply: Object.freeze({ location, name }) as EtagConcurrencyPolicy["apply"],
  });
}
