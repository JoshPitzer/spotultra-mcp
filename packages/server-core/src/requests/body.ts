import { isPlainJsonObject, readOwnDataValue } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { digestHex } from "../shared/digest.js";
import { ADDRESS_ROOT, BODY_ROOT, LOCATIONS } from "../shared/addresses.js";
import type { SqlTokenRequest } from "../shared/wire.js";
import { binaryRequest, isBinaryBody } from "./binary.js";
import { requestsConfig } from "./config.js";
import { resolveCredentials, validateCredentialInputs } from "./credential-resolution.js";
import { validateMemberGroups, validateNestedDiscriminators, validateWrappers } from "./discriminators.js";
import { place } from "./json.js";
import { placeholderCount, placeholderRefused, planSqlToken } from "./sql-token.js";
import { RequestCompositionError, type ComposeRequestInput, type RequestSlot, type RequestViolation } from "./types.js";
import { serializeXml } from "./xml.js";

const errors = requestsConfig.errors;
const policy = requestsConfig.wire.policy;
const memberTypes = shared.contract.member_types;
const textEncoding = shared.text.encoding as BufferEncoding;

interface RequestBody {
  readonly wire?: string | Uint8Array;
  readonly preview: unknown;
  readonly content_type?: string;
  readonly sql_token?: SqlTokenRequest;
}

type ShownAs = ReadonlyMap<string, Readonly<Record<string, unknown>>> | undefined;

interface ShortenedText {
  readonly bytes: number;
  readonly sha256: string;
}

interface RedactedCredential {
  readonly binding: string;
  readonly redacted: boolean;
  readonly decoded_bytes: number;
}

function shortened(value: unknown, limit: number | undefined, shownAs: ShownAs): unknown {
  if (typeof value === "string") {
    const shown = shownAs?.get(value);
    if (shown !== undefined) return shown;
    const bytes = Buffer.byteLength(value, textEncoding);
    return limit !== undefined && bytes > limit ? { bytes, sha256: digestHex(value) } satisfies ShortenedText : value;
  }
  if (Array.isArray(value)) return value.map((entry) => shortened(entry, limit, shownAs));
  if (isPlainJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, shortened(entry, limit, shownAs)]));
  return value;
}

function serializeBody(value: unknown, format: string | undefined, policy: ComposeRequestInput["wire_policy"]): string {
  if (format === shared.xml.wire_format) return serializeXml(value, policy);
  if (format !== shared.text.wire_format) return JSON.stringify(value);
  if (typeof value !== "string") throw new RequestCompositionError(errors.body_invalid);
  return value;
}

export function composeBody(input: ComposeRequestInput, slots: readonly RequestSlot[], values: Record<string, unknown>): RequestBody {
  if (!input.contract.body || input.wire_policy?.request_body === policy.request_body.none) return { preview: null };
  const bodyContract = input.contract.body;
  validateCredentialInputs(input.contract, values, input.stand_ins);
  const root = readOwnDataValue(values, BODY_ROOT);
  if (isBinaryBody(bodyContract)) {
    if (!root.present && !bodyContract.required) return { preview: null };
    const encoded = binaryRequest(input.contract, root.value, input.wire_policy, input.shown_as, input.review_key);
    return { wire: encoded.body, preview: shortened(encoded.preview, input.limits.display_max_text_bytes, input.shown_as), content_type: encoded.content_type };
  }
  const preview = Object.create(null) as Record<string, unknown>;
  const wire = Object.create(null) as Record<string, unknown>;
  const token = planSqlToken(input.contract, values, slots, input.limits);
  const credentials = new Map(resolveCredentials(input.contract, values, input.bindings, token.filled).map((entry) => [entry.path, entry]));
  let present = false;
  let rootBody: unknown;
  for (const slot of slots) {
    if (slot.location !== LOCATIONS.body) continue;
    const found = readOwnDataValue(values, slot.key);
    if (!found.present) continue;
    present = true;
    if (slot.name === ADDRESS_ROOT) { rootBody = found.value; continue; }
    const credential = credentials.get(slot.name);
    const displayValue = token.preview.has(slot.key) ? token.preview.get(slot.key) : credential ? { binding: credential.binding, redacted: true, decoded_bytes: credential.bytes.length } satisfies RedactedCredential : found.value;
    const wireValue = token.wire.has(slot.key) ? token.wire.get(slot.key) : credential ? new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(credential.bytes) : found.value;
    if (!place(preview, slot.name, JSON.parse(JSON.stringify(displayValue)) as unknown) || !place(wire, slot.name, JSON.parse(JSON.stringify(wireValue)) as unknown)) throw new RequestCompositionError(errors.body_invalid);
  }
  if (!present && !bodyContract.required) {
    const absent: RequestViolation[] = [];
    validateMemberGroups(input.contract, undefined, absent);
    if (absent.length) throw new RequestCompositionError(errors.compose_refused, absent);
    return { preview: null };
  }
  const previewBody = bodyContract.root.type === memberTypes.object ? preview : rootBody;
  const wireBody = bodyContract.root.type === memberTypes.object ? wire : rootBody;
  const violations: RequestViolation[] = [];
  const known = new Set(slots.map((slot) => slot.key));
  validateNestedDiscriminators(input.contract, input.enums, wireBody, known, violations, input.stand_ins);
  if (wireBody !== previewBody) validateNestedDiscriminators(input.contract, input.enums, previewBody, known, violations, input.stand_ins);
  validateWrappers(input.contract, wireBody, violations);
  validateMemberGroups(input.contract, wireBody, violations);
  if (violations.length) throw new RequestCompositionError(errors.compose_refused, violations, violations.some((entry) => entry.code === requestsConfig.violations.codes.spooled_unavailable) ? requestsConfig.spooled.unavailable : undefined);
  if (bodyContract.root.type === memberTypes.object && !isPlainJsonObject(wireBody)) throw new RequestCompositionError(errors.body_invalid);
  const xml = bodyContract.wireFormat === shared.xml.wire_format;
  const text = serializeBody(wireBody, bodyContract.wireFormat, input.wire_policy);
  const spooledPlaceholders = [...input.stand_ins?.values() ?? []].reduce((total, standIn) => total + standIn.placeholders, 0);
  if (token.fills.length > 0 && xml || placeholderCount(text) + spooledPlaceholders !== token.fills.length) placeholderRefused();
  return {
    wire: text, preview: shortened(previewBody, input.limits.display_max_text_bytes, input.shown_as), content_type: bodyContract.mediaType ?? input.wire_policy?.media_type ?? (xml ? shared.http.media_types.xml : shared.http.media_types.json),
    ...(token.fills.length === 0 ? {} : { sql_token: { fills: token.fills } }),
  };
}
