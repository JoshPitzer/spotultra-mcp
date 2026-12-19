import { address, LOCATIONS, locationPrefix, RESPONSE_HEADER_PREFIX, RESPONSE_PREFIX } from "../../shared/addresses.js";
import { shared } from "../../shared/config.js";
import type { LoadedOperationContract, OperationMethod, RequestSection, ResponseVariant } from "../model/types.js";
import { PATTERNS, TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";

const pathPrefix = locationPrefix(LOCATIONS.path);

export function compileRecovery(variants: readonly ResponseVariant[], paths: RequestSection | null, method: OperationMethod, explicitRead: boolean): LoadedOperationContract["recovery"] {
  for (const { status, lifecycle, headers } of variants) {
    if (!("read" in lifecycle) || lifecycle.reads) continue;
    const read = lifecycle.read;
    if (!read.recoverUncertainWrite) continue;
    if (explicitRead || shared.http.read_methods.includes(method) || !read.target || read.initial || read.match || read.result ||
        !read.completion.path.startsWith(RESPONSE_PREFIX)) fail();
    const scope = paths?.members ?? [];
    const handle = read.bindings.find(binding => binding.from.startsWith(RESPONSE_HEADER_PREFIX));
    if (!handle || !handle.to.startsWith(pathPrefix) || read.bindings.length !== scope.length + 1 ||
        !scope.every(member => read.bindings.some(binding => binding.from === address(LOCATIONS.path, member.name) && binding.to === binding.from))) fail();
    const header = handle.from.slice(RESPONSE_HEADER_PREFIX.length).toLowerCase();
    const source = headers?.find(member => member.name.toLowerCase() === header);
    if (!PATTERNS.control_header_name.test(header) || header === shared.http.headers.location || source?.type !== TYPES.string || source.sensitivity ||
        !headers?.some(member => member.name.toLowerCase() === shared.http.headers.location)) fail();
    return Object.freeze({ status, read, header, slot: handle.to });
  }
  return undefined;
}
