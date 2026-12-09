import { Agent } from "undici";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";

export type DispatcherRun = <T>(work: (dispatcher: () => Agent) => Promise<T>) => Promise<T>;

interface SharedDispatcher {
  readonly agent: Agent;
  owners: number;
}

let shared: SharedDispatcher | undefined;

export function acquireDispatcher() {
  const settings = executionConfig.transport;
  const pool = shared ??= { agent: new Agent({ headersTimeout: settings.no_time_limit, bodyTimeout: settings.no_time_limit }), owners: 0 };
  pool.owners += 1;
  let active = 0;
  let released = false;
  let drained: (() => void) | undefined;
  let closing: Promise<void> | undefined;
  return {
    dispatcher: pool.agent,
    getDispatcher(): Agent {
      if (released) throw new OperationExecutorError(executionConfig.codes.ticket_store_closed);
      return pool.agent;
    },
    async run<T>(work: (dispatcher: () => Agent) => Promise<T>): Promise<T> {
      if (released) {
        let scoped: { getDispatcher(): Agent; close(): Promise<void> } | undefined;
        try { return await work(() => (scoped ??= acquireDispatcher()).getDispatcher()); }
        finally { await scoped?.close(); }
      }
      active += 1;
      try { return await work(() => pool.agent); }
      finally {
        active -= 1;
        if (active === 0) drained?.();
      }
    },
    close(): Promise<void> {
      closing ??= (async () => {
        while (active > 0) await new Promise<void>((resolve) => { drained = resolve; });
        released = true;
        pool.owners -= 1;
        if (pool.owners !== 0) return;
        if (shared === pool) shared = undefined;
        await pool.agent.close();
      })();
      return closing;
    },
  };
}

export function retainOperationDispatcher(): { close(): Promise<void> } {
  const owner = acquireDispatcher();
  return Object.freeze({ close: owner.close });
}
