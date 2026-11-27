import type { ResolvedExecutorForm } from "../../ports/index.js";
import { operationIdentity } from "../compose.js";
import { operationForm } from "../form.js";
import { run } from "./outcome.js";
import { requestRecord, type ExecutorParts } from "./parts.js";

export async function form(parts: ExecutorParts, request: unknown): Promise<ResolvedExecutorForm> {
  let resolved: ResolvedExecutorForm["resolved"];
  const reply = await run(parts, request, async () => {
    const identity = operationIdentity(requestRecord(request), parts.input);
    const operation = await parts.resolver.load(identity.provider, identity.id);
    const document = await operationForm(parts.input, operation, parts.requestMember);
    resolved = { contract: operation.contract, document };
    return document;
  });
  return reply.outcome === "refused" || resolved === undefined ? { reply } : { reply, resolved };
}
