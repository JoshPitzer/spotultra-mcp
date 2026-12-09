import type { ContractValidationContext } from "../validation/options.js";
import { shared } from "../../shared/config.js";
import { KEYS } from "../schema/vocabulary.js";
import { isPrivateArtifactMediaType } from "./artifacts.js";
import { fail } from "../validation/errors.js";
import { readOwnDataValue } from "../validation/json.js";

export function loadWireFormat(context: ContractValidationContext, obj: object): { readonly wireFormat?: string; readonly mediaType?: string } {
  const wire = readOwnDataValue(obj, KEYS.wire_format);
  const media = readOwnDataValue(obj, KEYS.media_type);
  if (!wire.present && !media.present) return Object.freeze({});
  if (!wire.present || !media.present || wire.value !== shared.xml.wire_format || typeof media.value !== "string" || !isPrivateArtifactMediaType(media.value, context.limits)) fail();
  return Object.freeze({ wireFormat: wire.value, mediaType: media.value });
}
