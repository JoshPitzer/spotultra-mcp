import { catalogConfig } from "../../catalog/config.js";
import type { InvocationContext } from "../../ports/index.js";
import { composeOperation, operationIdentity } from "../compose.js";
import { executorConfig } from "./config.js";
import { fileValues, holdsSpooled, releaseSpooled, spoolValues } from "./files.js";
import type { ComposedTicket } from "../state.js";
import { active, object } from "../errors.js";
import { referencedValues } from "./references.js";
import type { ExecutorParts } from "./parts.js";
import { checkApproval, writeKey } from "../uncertain.js";
import { followVerifiedRefresh } from "./dispatch.js";
import { recoverRefresh } from "../recovery.js";
import type { TransportObservation } from "../transport.js";

const args = executorConfig.arguments;

async function textsOutsideValues(parts: ExecutorParts, request: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { [args.values]: values, ...rest } = request;
  if (parts.input.spool === undefined || !holdsSpooled(parts, rest)) return request;
  return { ...await parts.input.spool.expand(rest) as Record<string, unknown>, ...Object.hasOwn(request, args.values) ? { [args.values]: values } : {} };
}

export type Prepared =
  | { readonly ticket: ComposedTicket; readonly outcome?: undefined }
  | { readonly ticket?: undefined; readonly outcome: Readonly<Record<string, unknown>> };

/**
 * Builds the request a single operation call sends: its stated input, values copied from saved results
 * (from_result), local files (from_file) and spooled texts. For a write it first settles an earlier attempt
 * of the same request whose outcome was unknown: a verified earlier write is returned as the outcome, and an
 * unsettled one is refused unless the call carries its retry_confirmation.
 */
export async function prepareCall(parts: ExecutorParts, request: Record<string, unknown>, context: InvocationContext, observation: TransportObservation, signal?: AbortSignal): Promise<Prepared> {
  const { [args.retry_confirmation]: approval, [args.from_result]: references, [args.from_file]: fromFile, ...input } = await textsOutsideValues(parts, request);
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
    const plain = references === undefined && local === undefined && spooled === undefined;
    ticket = await composeOperation(parts.input, parts.resolver, plain ? { ...input, [args.values]: stated ?? {} } : { ...input, [args.values]: { ...given, ...referenced, ...local?.values } }, undefined, shown, held);
    if (ticket.operation.entry.effect === catalogConfig.effects.write || approval !== undefined) {
      const key = writeKey(ticket.operation.entry.id, ticket.request.display);
      const previous = parts.uncertain.get(context, key);
      if (previous?.correlation && !previous.active) {
        const recovered = await recoverRefresh(parts, ticket, context, observation, previous.correlation, signal);
        if (recovered) {
          const outcome = await followVerifiedRefresh(parts, ticket, context, observation, recovered, signal);
          parts.uncertain.resolved(context, key, previous.token);
          await parts.release(ticket);
          return { outcome };
        }
      }
      checkApproval(previous, approval);
    }
    active(signal);
    return { ticket: typeof approval === "string" ? { ...ticket, retryConfirmation: approval } : ticket };
  } catch (error) {
    if (ticket) await parts.release(ticket);
    else if (spooled !== undefined) await releaseSpooled(parts, spooled.held);
    throw error;
  }
}
