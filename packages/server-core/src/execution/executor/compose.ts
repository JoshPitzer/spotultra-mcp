import { catalogConfig } from "../../catalog/config.js";
import type { CapabilityExecution } from "../../ports/index.js";
import type { InvocationContext } from "../../ports/index.js";
import { composeOperation, compositionDocument, operationIdentity } from "../compose.js";
import { executionConfig } from "../config.js";
import { fileValues, holdsSpooled, releaseSpooled, spoolValues } from "./files.js";
import { object } from "../errors.js";
import { run } from "./outcome.js";
import { referencedValues } from "./stored.js";
import { requestRecord, type ExecutorParts } from "./parts.js";
import { clearTicket } from "../state.js";
import { refuseUncertain, requestDigest } from "../uncertain.js";

const args = executionConfig.arguments;

export function compose(parts: ExecutorParts, request: unknown, context: InvocationContext, signal?: AbortSignal): Promise<CapabilityExecution> {
  return run(parts, request, async () => {
    const { [args.values]: stated, ...record } = requestRecord(request);
    const outside = requestRecord(await parts.input.spool?.expand(record) ?? record);
    const { [args.from_result]: references, [args.from_file]: fromFile, ...input } = stated === undefined ? outside : { ...outside, [args.values]: stated };
    const original = object(stated) ? stated : {};
    const referenced = references === undefined ? {} : await referencedValues(parts, references, original, context);
    const identity = operationIdentity(input, parts.input);
    const spooled = holdsSpooled(parts, original) ? await spoolValues(parts, await parts.resolver.load(identity.provider, identity.id), original) : undefined;
    try {
      signal?.throwIfAborted();
      const given = spooled?.values ?? original;
      const local = fromFile === undefined ? undefined : await fileValues(parts, await parts.resolver.load(identity.provider, identity.id), fromFile, { ...given, ...referenced });
      const shown = spooled === undefined ? local?.shown : new Map([...spooled.shown, ...local?.shown ?? []]);
      const held = spooled === undefined ? local?.held : new Map([...spooled.held, ...local?.held ?? []]);
      const ticket = await composeOperation(parts.input, parts.resolver, references === undefined && local === undefined && spooled === undefined ? input : { ...input, [args.values]: { ...given, ...referenced, ...local?.values } }, undefined, shown, held);
      if (ticket.operation.entry.effect === catalogConfig.effects.write && parts.uncertain.has(context, requestDigest(ticket.request.display))) {
        await clearTicket(ticket, parts.input.spool);
        refuseUncertain();
      }
      const digest = parts.digests.issue(ticket, context);
      return compositionDocument(ticket, digest, parts.input.limits.ticket_ttl_ms);
    } catch (error) {
      if (spooled !== undefined) await releaseSpooled(parts, spooled.held);
      throw error;
    }
  });
}
