import type { RequestDescriptor } from "../model/types.js";
import type { ContractValidationContext } from "../validation/options.js";
import { shared } from "../../shared/config.js";
import { KEYS, TYPES } from "../schema/vocabulary.js";
import { isPrivateArtifactMediaType } from "./artifacts.js";
import { fail } from "../validation/errors.js";
import { readOwnDataValue } from "../validation/json.js";

export function loadWireFormat(context: ContractValidationContext, obj: object, requestRoot?: RequestDescriptor): { readonly wireFormat?: string; readonly mediaType?: string } {
  const wire = readOwnDataValue(obj, KEYS.wire_format);
  const media = readOwnDataValue(obj, KEYS.media_type);
  if (!wire.present && !media.present) return Object.freeze({});
  if (!wire.present || !media.present || !isPrivateArtifactMediaType(media.value, context.limits)) fail();
  if (wire.value === shared.text.wire_format) {
    if (requestRoot?.type !== TYPES.string || requestRoot.format !== undefined || media.value !== shared.http.media_types.plain_text) fail();
  } else if (wire.value !== shared.xml.wire_format) fail();
  return Object.freeze({ wireFormat: wire.value, mediaType: media.value });
}
