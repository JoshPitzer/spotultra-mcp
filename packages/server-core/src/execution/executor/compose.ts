import { catalogConfig } from "../../catalog/config.js";
import type { CapabilityExecution } from "../../ports/index.js";
import type { InvocationContext } from "../../ports/index.js";
import { composeOperation, compositionDocument, operationIdentity } from "../compose.js";
import { executorConfig } from "./config.js";
import { fileValues, holdsSpooled, releaseSpooled, spoolValues } from "./files.js";
import { finiteJson, object, OperationExecutorError } from "../errors.js";
import { run } from "./outcome.js";
import { referencedValues } from "./stored.js";
import { requestRecord, type ExecutorParts } from "./parts.js";
import { refuseUncertain, requestDigest } from "../uncertain.js";

const args = executorConfig.arguments;

async function textsOutsideValues(parts: ExecutorParts, request: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { [args.values]: values, ...rest } = request;
  if (parts.input.spool === undefined || !holdsSpooled(parts, rest)) return request;
  return { ...await parts.input.spool.expand(rest) as Record<string, unknown>, ...Object.hasOwn(request, args.values) ? { [args.values]: values } : {} };
}

export function compose(parts: ExecutorParts, request: unknown, context: InvocationContext, signal?: AbortSignal): Promise<CapabilityExecution> {
  return run(parts, request, async () => {
    const { [args.from_result]: references, [args.from_file]: fromFile, ...input } = await textsOutsideValues(parts, requestRecord(request));
    const stated = input[args.values];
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
        await parts.release(ticket);
        refuseUncertain();
      }
      signal?.throwIfAborted();
      const { entry, provider, enums } = ticket.operation;
      const digest = parts.digests.issue({ ...ticket, operation: { entry, provider, enums } }, context);
      const document = compositionDocument(ticket, digest, parts.input.limits.ticket_ttl_ms);
      try { finiteJson(document, parts.input.limits.result_max_bytes, parts.input.limits.json_max_depth); }
      catch (error) {
        parts.digests.consume(digest, context);
        await parts.release(ticket);
        if (error instanceof OperationExecutorError && error.code === executorConfig.codes.json_too_large) throw new OperationExecutorError(error.code, { message: executorConfig.files.messages.review_too_large });
        throw error;
      }
      return document;
    } catch (error) {
      if (spooled !== undefined) await releaseSpooled(parts, spooled.held);
      throw error;
    }
  });
}
