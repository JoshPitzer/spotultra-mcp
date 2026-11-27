import type { ComposedOperationRequest } from "../requests/index.js";
import type { ResponsePolicy } from "./projection.js";
import type { ResolvedOperation } from "./resolve.js";
import type { ReconciliationTracking } from "../lifecycle/index.js";
import type { DownloadedFile, OperationSpool } from "../ports/index.js";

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

export async function clearTicket(ticket: ComposedTicket, spool: OperationSpool | undefined): Promise<void> {
  const body = ticket.request.body;
  if (body instanceof Uint8Array) body.fill(0);
  else if (typeof body === "object") {
    const released: Promise<void>[] = [];
    for (const part of body.parts) {
      if (part instanceof Uint8Array) part.fill(0);
      else if (part.spooled && spool !== undefined) released.push(spool.release(part.location));
    }
    await Promise.all(released);
  }
}
