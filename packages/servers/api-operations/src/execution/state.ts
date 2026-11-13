import type { ComposedOperationRequest } from "../requests/index.js";
import type { ResponsePolicy } from "./projection.js";
import type { ResolvedOperation } from "./resolve.js";
import type { ArtifactBinding } from "./artifacts.js";
import type { ReconciliationTracking } from "../lifecycle/index.js";

export interface ComposedTicket {
  readonly operation: ResolvedOperation;
  readonly request: ComposedOperationRequest;
  readonly policy: ResponsePolicy;
  readonly linked: Readonly<Record<string, string>>;
  readonly artifact?: ArtifactBinding;
}

export interface ResumeTicket {
  readonly provider: string;
  readonly id: string;
  readonly source_digest: string;
  readonly variant_status: number;
  readonly tracking: ReconciliationTracking;
  readonly policy: ResponsePolicy;
  readonly linked: Readonly<Record<string, string>>;
}

export function clearTicket(ticket: ComposedTicket): void {
  if (ticket.request.body instanceof Uint8Array) ticket.request.body.fill(0);
}
