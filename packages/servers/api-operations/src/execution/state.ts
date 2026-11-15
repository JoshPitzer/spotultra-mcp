import type { ComposedOperationRequest } from "../requests/index.js";
import type { ResponsePolicy } from "./projection.js";
import type { ResolvedOperation } from "./resolve.js";
import type { ReconciliationTracking } from "../lifecycle/index.js";
import type { DownloadedFile } from "../ports/index.js";

export interface ComposedTicket {
  readonly operation: ResolvedOperation;
  readonly request: ComposedOperationRequest;
  readonly policy: ResponsePolicy;
  readonly linked: Readonly<Record<string, string>>;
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

export interface StoredTicket {
  readonly provider: string;
  readonly id: string;
  readonly source_digest: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly files: readonly DownloadedFile[];
  readonly paged: boolean;
}

export function clearTicket(ticket: ComposedTicket): void {
  if (ticket.request.body instanceof Uint8Array) ticket.request.body.fill(0);
}
