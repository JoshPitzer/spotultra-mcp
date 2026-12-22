import { shared } from "../../shared/config.js";
import type { EtagConcurrencyPolicy, RequestSection, ResponseVariant } from "../model/types.js";
import { PATTERNS, TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { controlsConfig } from "./config.js";

const { lifecycle_kinds: LIFECYCLE } = controlsConfig.grammar;

export function validateHost(
  host: string,
  hostParameters: RequestSection | null,
  responseVariants: readonly ResponseVariant[],
  concurrency: EtagConcurrencyPolicy | null,
): void {
  const name = PATTERNS.host_template.exec(host)?.[1];
  if (name === undefined) {
    if (hostParameters !== null || !PATTERNS.host.test(host)) {fail();}
    return;
  }
  const [member, ...others] = hostParameters?.members ?? [];
  if (
    member === undefined || others.length > 0 || member.name !== name || !member.required ||
    member.type !== TYPES.string || member.format !== shared.formats.names.uri ||
    member.sensitivity !== undefined || member.credentialInput !== undefined
  ) {fail();}
  if (concurrency !== null || responseVariants.some((variant) => variant.lifecycle.kind !== LIFECYCLE.terminal)) {fail();}
}
