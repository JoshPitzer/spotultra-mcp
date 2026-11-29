import { catalogConfig } from "../../catalog/config.js";
import type { CapabilityExecution } from "../../ports/index.js";
import type { InvocationContext } from "../../ports/index.js";
import { composeOperation, compositionDocument, operationIdentity } from "../compose.js";
import { executorConfig } from "./config.js";
import { fileValues, holdsSpooled, releaseSpooled, spoolValues } from "./files.js";
import { shared } from "../../shared/config.js";
import type { ComposedTicket } from "../state.js";
import { active, finiteJson, object } from "../errors.js";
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

async function reviewReply(parts: ExecutorParts, ticket: ComposedTicket, signal?: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
  const review = compositionDocument(ticket);
  const limits = parts.input.limits;
  const settings = executorConfig.results.review;
  const text = finiteJson(review, undefined, limits.json_max_depth);
  const budget = Math.min(settings.inline_target_bytes, limits.result_max_bytes - settings.receipt_reserve_bytes);
  if (Buffer.byteLength(text) <= budget) return review;

  const file = await parts.input.downloads.write({
    plane: review.plane, number: review.id, filenames: [settings.filename], media_type: shared.http.media_types.json, owner_only: true,
    body: new Blob([JSON.stringify(review, null, settings.indent_spaces)]).stream(),
  }, signal);
  return {
    plane: review.plane, id: review.id, operation_sha256: review.operation_sha256, effect: review.effect,
    execution_identity: review.execution_identity, method: review.request.method,
    ...(limits.requests.display_max_text_bytes !== undefined && Buffer.byteLength(review.request.url) <= limits.requests.display_max_text_bytes ? { target_url: review.request.url } : {}),
    review_file: file, next_step: settings.instruction,
  };
}

export function compose(parts: ExecutorParts, request: unknown, context: InvocationContext, signal?: AbortSignal): Promise<CapabilityExecution> {
  return run(parts, request, async () => {
    const { [args.from_result]: references, [args.from_file]: fromFile, ...input } = await textsOutsideValues(parts, requestRecord(request));
    const stated = input[args.values];
    const original = object(stated) ? stated : {};
    const referenced = references === undefined ? {} : await referencedValues(parts, references, original, context);
    const identity = operationIdentity(input, parts.input);
    const spooled = holdsSpooled(parts, original) ? await spoolValues(parts, await parts.resolver.load(identity.provider, identity.id), original) : undefined;
    let ticket: ComposedTicket | undefined;
    try {
      active(signal);
      const given = spooled?.values ?? original;
      const local = fromFile === undefined ? undefined : await fileValues(parts, await parts.resolver.load(identity.provider, identity.id), fromFile, { ...given, ...referenced });
      const shown = spooled === undefined ? local?.shown : new Map([...spooled.shown, ...local?.shown ?? []]);
      const held = spooled === undefined ? local?.held : new Map([...spooled.held, ...local?.held ?? []]);
      ticket = await composeOperation(parts.input, parts.resolver, references === undefined && local === undefined && spooled === undefined ? input : { ...input, [args.values]: { ...given, ...referenced, ...local?.values } }, undefined, shown, held);
      if (ticket.operation.entry.effect === catalogConfig.effects.write && parts.uncertain.has(context, requestDigest(ticket.request.display))) refuseUncertain();
      active(signal);
      const review = await reviewReply(parts, ticket, signal);
      active(signal);
      const { entry, provider, enums } = ticket.operation;
      const digest = parts.digests.issue({ ...ticket, operation: { entry, provider, enums } }, context);
      try {
        const ttl = parts.input.limits.ticket_ttl_ms;
        const reply = { ...review, digest, ...(ttl === undefined ? {} : { expires_in_ms: ttl }) };
        finiteJson(reply, parts.input.limits.result_max_bytes, parts.input.limits.json_max_depth);
        return reply;
      } catch (error) {
        parts.digests.consume(digest, context);
        throw error;
      }
    } catch (error) {
      if (ticket) await parts.release(ticket);
      else if (spooled !== undefined) await releaseSpooled(parts, spooled.held);
      throw error;
    }
  });
}
