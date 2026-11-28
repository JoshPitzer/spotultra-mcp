import type { PageSearch } from "../../lifecycle/index.js";
import type { OperationExecutorInput } from "../../ports/index.js";
import type { AppliedPrecondition } from "../lifecycle.js";
import { executorConfig } from "./config.js";
import { object, OperationExecutorError } from "../errors.js";
import type { ResponsePolicy } from "../projection.js";
import type { OperationResolver, ResolvedOperation } from "../resolve.js";
import type { ComposedTicket, ResumeTicket, StoredTicket } from "../state.js";
import type { TicketStore } from "../tickets.js";
import type { UncertainWrites } from "../uncertain.js";

export interface ExecutorParts {
  readonly release: (ticket: ComposedTicket) => Promise<void>;
  readonly input: OperationExecutorInput;
  readonly requestMember: (key: string) => string;
  readonly resolver: OperationResolver;
  readonly digests: TicketStore<ComposedTicket>;
  readonly resumes: TicketStore<ResumeTicket>;
  readonly results: TicketStore<StoredTicket>;
  readonly uncertain: UncertainWrites;
}

export interface SendPlan {
  readonly operation: ResolvedOperation;
  readonly policy: ResponsePolicy;
  readonly linked: Readonly<Record<string, string>>;
  readonly precondition?: AppliedPrecondition;
  readonly pageSearch?: PageSearch;
}

export function requestRecord(request: unknown): Record<string, unknown> {
  if (!object(request)) throw new OperationExecutorError(executorConfig.codes.invalid_input);
  return request;
}
