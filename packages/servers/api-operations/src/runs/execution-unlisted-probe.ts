import { KEYS, executionConfig, isObject, readPath, recordMemberPath, type IdentitySource, type InvocationOutcome } from "@spotultra/server-core";
import { readerKinds, type UnlistedProbe } from "../planning/execution-contract.js";
import { pagingModes } from "./codes.js";
import { runsConfig } from "./config.js";
import { executionFailure } from "./execution-failures.js";
import type { RunLists } from "./execution-lists.js";
import type { RunTransport } from "./execution-transport.js";
import { equalValue } from "./match.js";
import { RunStop } from "./run-errors.js";
import type { ProbeRead } from "./types.js";

const { codes, limits } = runsConfig;
const stops = codes.stop_reasons;
const invoked = executionConfig.invoke.statuses;

export class RunUnlistedProbe {
  constructor(private readonly lists: Pick<RunLists, "readBase">, private readonly transport: Pick<RunTransport, "read">, private readonly signal: AbortSignal) {}

  private probeFailure(probe: UnlistedProbe, error: unknown): ProbeRead {
    if (error instanceof RunStop && error.reason === stops.compose_refused && !this.signal.aborted) return { operation: probe.operation, kind: probe.kind, status: error.reason };
    const outcome = error instanceof RunStop ? error.outcome : undefined;
    if (outcome === undefined || this.signal.aborted || outcome.status !== invoked.failed && outcome.status !== invoked.refused) throw error;
    return { operation: probe.operation, kind: probe.kind, status: outcome.status, ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }) };
  }

  async read(probe: UnlistedProbe, source: IdentitySource, values: Record<string, unknown>, id: string): Promise<{ readonly read: ProbeRead; readonly record?: unknown }> {
    if (probe.kind === readerKinds.list) {
      try {
        const read = await this.lists.readBase(probe.operation, probe.records ?? "", probe.paging ?? { [KEYS.by]: pagingModes.none }, values);
        return { read: { operation: probe.operation, kind: probe.kind, status: invoked.completed, ...(read.http_status === undefined ? {} : { http_status: read.http_status }) }, record: {} };
      } catch (error) { return { read: this.probeFailure(probe, error) }; }
    }
    let outcome: InvocationOutcome;
    try { outcome = await this.transport.read(probe.operation, values, false); }
    catch (error) { return { read: this.probeFailure(probe, error) }; }
    if (outcome.status !== invoked.completed) return { read: this.probeFailure(probe, executionFailure(probe.operation, outcome)) };
    const path = recordMemberPath(source[KEYS.records], source[KEYS.identity]);
    const same = path !== undefined && equalValue(readPath(outcome.body, path), id);
    const read: ProbeRead = { operation: probe.operation, kind: probe.kind, status: same ? invoked.completed : limits.different_id_status, ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }) };
    return same && isObject(outcome.body) ? { read, record: outcome.body } : { read };
  }
}
