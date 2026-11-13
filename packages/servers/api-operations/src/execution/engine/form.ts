import type { CapabilityExecution } from "../../ports/index.js";
import { operationIdentity } from "../compose.js";
import { operationForm } from "../form.js";
import { run } from "./outcome.js";
import { requestRecord, type EngineParts } from "./parts.js";

export function form(parts: EngineParts, request: unknown): Promise<CapabilityExecution> {
  return run(parts, request, async () => {
    const identity = operationIdentity(requestRecord(request), parts.input);
    const operation = await parts.resolver.load(identity.provider, identity.id);
    return operationForm(parts.input, operation);
  });
}
