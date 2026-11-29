import type { ComposedOperationRequest } from "../requests/index.js";
import type { ResponsePolicy } from "./projection.js";
import type { ResolvedOperation } from "./resolve.js";
import type { ReconciliationTracking } from "../lifecycle/index.js";
import type { DownloadedFile, OperationSpool } from "../ports/index.js";
import type { TicketStore } from "./tickets.js";

export interface PreparedTicket {
  readonly retryConfirmation?: string;
  readonly operation: Omit<ResolvedOperation, "contract">;
  readonly request: ComposedOperationRequest;
  readonly policy: ResponsePolicy;
  readonly linked: Readonly<Record<string, string>>;
}

export interface ComposedTicket extends PreparedTicket {
  readonly operation: ResolvedOperation;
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

export type SavedResultStore = Pick<TicketStore<StoredTicket>, "issue" | "read" | "close">;

export interface StoredTicket {
  readonly provider: string;
  readonly id: string;
  readonly source_digest: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly files: readonly DownloadedFile[];
  readonly paged: boolean;
}

async function clearTicket(ticket: PreparedTicket, spool: OperationSpool | undefined): Promise<void> {
  const body = ticket.request.body;
  if (body instanceof Uint8Array) body.fill(0);
  else if (typeof body === "object") {
    const released: Promise<void>[] = [];
    for (const part of body.parts) {
      if (part instanceof Uint8Array) part.fill(0);
      else if (part.spooled && spool !== undefined) released.push(spool.release(part.location));
    }
    await Promise.allSettled(released);
  }
}

export function createTicketDisposal(spool: OperationSpool | undefined) {
  const pending = new Set<Promise<void>>();
  return {
    release(ticket: PreparedTicket): Promise<void> {
      const work = clearTicket(ticket, spool).catch(() => undefined).finally(() => { pending.delete(work); });
      pending.add(work);
      return work;
    },
    async drain(): Promise<void> {
      while (pending.size) await Promise.all(pending);
    },
  };
}
