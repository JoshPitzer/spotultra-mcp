import { catalogConfig } from "../../catalog/config.js";
import { contractsConfig } from "../../contracts/config.js";
import type { CapabilityExecution } from "../../ports/index.js";
import { shared } from "../../shared/config.js";
import type { InvocationContext } from "../../ports/index.js";
import { composeOperation, operationIdentity, requireOperationDigest } from "../compose.js";
import { executorConfig } from "./config.js";
import { OperationExecutorError } from "../errors.js";
import { verifyLinkedDigests } from "../links.js";
import { responsePolicy, selectedPaths } from "../projection.js";
import type { TransportObservation } from "../transport.js";
import { continueLifecycle, sendComposed } from "./dispatch.js";
import { refuseUncertain, requestDigest, uncertainOutcome } from "../uncertain.js";
import { run } from "./outcome.js";
import { requestRecord, type ExecutorParts } from "./parts.js";

const codes = executorConfig.codes;
const args = executorConfig.arguments;

type Mode = (parts: ExecutorParts, input: Record<string, unknown>, context: InvocationContext, observation: TransportObservation, signal?: AbortSignal) => Promise<Readonly<Record<string, unknown>>>;

function text(value: unknown): string {
  if (typeof value !== "string") throw new OperationExecutorError(codes.invalid_input);
  return value;
}

const byDigest: Mode = async (parts, input, context, observation, signal) => {
  const ticket = parts.digests.consume(text(input[args.digest]), context);
  if (!ticket) throw new OperationExecutorError(codes.digest_unknown);
  const request = requestDigest(ticket.request.display);
  const write = ticket.operation.entry.effect === catalogConfig.effects.write;
  try {
    if (write && parts.uncertain.has(context, request)) refuseUncertain();
    const entry = ticket.operation.entry;
    const current = await parts.resolver.load(entry.provider, entry.reference_id);
    requireOperationDigest({ [args.operation_sha256]: entry.contract_sha256 }, current);
    await verifyLinkedDigests(ticket.linked, parts.resolver);
    const verified = { ...ticket, operation: { ...ticket.operation, contract: current.contract } };
    return await sendComposed(parts, verified, context, observation, input[args.wait_for_completion], signal);
  } catch (error) {
    const details = error instanceof OperationExecutorError ? error.details : {};
    if (uncertainOutcome(write, observation, details)) parts.uncertain.mark(context, request);
    throw error;
  } finally { await parts.release(ticket); }
};

const direct: Mode = async (parts, input, context, observation, signal) => {
  const ticket = await composeOperation(parts.input, parts.resolver, { ...input, [args.values]: input[args.values] ?? {} }, (operation) => {
    if (operation.entry.effect !== catalogConfig.effects.read) throw new OperationExecutorError(codes.write_requires_compose);
  });
  try {
    return await sendComposed(parts, ticket, context, observation, input[args.wait_for_completion], signal);
  } finally { await parts.release(ticket); }
};

const byResumeToken: Mode = async (parts, input, context, observation, signal) => {
  const ticket = parts.resumes.consume(text(input[args.resume_token]), context);
  if (!ticket) throw new OperationExecutorError(codes.resume_token_unknown);
  const operation = await parts.resolver.load(ticket.provider, ticket.id);
  requireOperationDigest({ [args.operation_sha256]: ticket.source_digest }, operation);
  await verifyLinkedDigests(ticket.linked, parts.resolver);
  const plan = { operation, policy: ticket.policy, linked: ticket.linked };
  return continueLifecycle(parts, plan, ticket.tracking.request, ticket.variant_status, { resume: ticket.tracking, once: input[args.wait_for_completion] === false, follow: input[args.wait_for_completion] === true }, context, observation, signal);
};

const byOperationId: Mode = async (parts, input, context, observation, signal) => {
  const operationId = text(input[args.lro_operation_id]);
  const identity = operationIdentity(input, parts.input);
  const operation = await parts.resolver.load(identity.provider, identity.id);
  requireOperationDigest(input, operation);
  const variant = operation.contract.responseVariants.find((candidate) => candidate.lifecycle.kind === contractsConfig.grammar.lifecycle_kinds.fabric_core_lro);
  if (!variant) throw new OperationExecutorError(shared.codes.lro_not_declared);
  const stated = responsePolicy(input, parts.input);
  const plan = { operation, policy: { ...stated, select: selectedPaths(operation.contract, stated.select) }, linked: {} };
  const request = { method: operation.contract.method, url: shared.http.origin_prefix + operation.contract.host, headers: {} };
  return continueLifecycle(parts, plan, request, variant.status, { operation_id: operationId, once: input[args.wait_for_completion] === false }, context, observation, signal);
};

function mode(input: Record<string, unknown>): Mode {
  if (args.digest in input) return byDigest;
  if (args.resume_token in input) return byResumeToken;
  if (args.lro_operation_id in input) return byOperationId;
  return direct;
}

export function send(parts: ExecutorParts, request: unknown, context: InvocationContext, signal?: AbortSignal): Promise<CapabilityExecution> {
  return run(parts, request, (observation) => {
    const input = requestRecord(request);
    return mode(input)(parts, input, context, observation, signal);
  });
}
