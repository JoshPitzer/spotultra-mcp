import type { JsonObject } from "@spotultra/server-core";
import { buildPlan, parsePlanRequest, type Plan } from "../planning/index.js";
import { runsConfig } from "./config.js";
import type { RunState } from "./types.js";
import { planningConfig } from "../planning/config.js";
import type { RunnerDependencies } from "./runner-types.js";

const { codes, limits } = runsConfig;
const statuses = codes.statuses;
const requestNames = planningConfig.answers.request;

export function createRunFactory(deps: RunnerDependencies, now: () => number) {
  async function plan(request: JsonObject): Promise<{ readonly plan: Plan; readonly request: ReturnType<typeof parsePlanRequest> }> {
    const parsed = parsePlanRequest({ [requestNames.goal]: request[requestNames.goal], ...(request[requestNames.answers] === undefined ? {} : { [requestNames.answers]: request[requestNames.answers] }) });
    return { plan: await buildPlan(deps.corpus, parsed), request: parsed };
  }

  function fresh(id: string, owner: string, startToken: string | undefined, computed: { readonly plan: Plan; readonly request: ReturnType<typeof parsePlanRequest> }, projection: Readonly<Record<string, unknown>>): RunState {
    return {
      id, owner, ...(startToken === undefined ? {} : { start_token: startToken }), request: computed.request, plan: computed.plan, projection, expires: now() + limits.run_ttl_ms, status: statuses.paused, busy: false,
      reads: new Map(), selections: new Map(), lookups: new Map(), unions: new Map(), childReads: new Map(), ownReads: new Map(), gone: [], unreadable: [], conversions: [], picked: new Map(), matched: new WeakMap(), kinFailures: new Map(), origins: deps.store.origins, unlisted: new WeakMap(), withheld: [], chosen: [], confirmed: new Map(), questions: [], notes: [], sent: false, tokens: new Map(), picks: [],
    };
  }

  return { plan, fresh };
}
