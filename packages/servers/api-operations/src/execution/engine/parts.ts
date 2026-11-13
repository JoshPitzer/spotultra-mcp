import type { OperationEngineInput } from "../../ports/index.js";
import { executionConfig } from "../config.js";
import { object, OperationEngineError } from "../errors.js";
import type { ArtifactBinding } from "../artifacts.js";
import type { ResponsePolicy } from "../projection.js";
import type { OperationResolver, ResolvedOperation } from "../resolve.js";
import type { ComposedTicket, ResumeTicket } from "../state.js";
import type { TicketStore } from "../tickets.js";

export interface EngineParts {
  readonly input: OperationEngineInput;
  readonly resolver: OperationResolver;
  readonly digests: TicketStore<ComposedTicket>;
  readonly resumes: TicketStore<ResumeTicket>;
}

export interface SendPlan {
  readonly operation: ResolvedOperation;
  readonly policy: ResponsePolicy;
  readonly linked: Readonly<Record<string, string>>;
  readonly artifact?: ArtifactBinding;
}

export function requestRecord(request: unknown): Record<string, unknown> {
  if (!object(request)) throw new OperationEngineError(executionConfig.codes.invalid_input);
  return request;
}
