import { shared } from "./config.js";
import { pattern } from "./pattern.js";

export interface InvocationContext {
  readonly tenant_id: string;
  readonly account_id: string;
}

const tenantId = pattern(shared.patterns.uuid);
const controlCharacters = pattern(shared.patterns.control_characters);

export function validInvocationContext(context: InvocationContext | undefined): context is InvocationContext {
  return !!context && typeof context.tenant_id === "string" && tenantId.test(context.tenant_id) && typeof context.account_id === "string"
    && context.account_id.length > 0 && context.account_id.length <= shared.limits.account_id_max_length && !controlCharacters.test(context.account_id);
}
