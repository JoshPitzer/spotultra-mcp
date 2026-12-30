import { planRequestMembers, buildPlan, parsePlanRequest, type Plan } from "../planning/execution-contract.js";
import type { JsonObject } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { RunState } from "./types.js";
import type { RunnerDependencies } from "./runner-types.js";

const { codes } = runsConfig;
const statuses = codes.statuses;
const requestNames = planRequestMembers;

export function planRequestOf(request: JsonObject): Readonly<Record<string, unknown>> {
  return { [requestNames.goal]: request[requestNames.goal], ...(request[requestNames.answers] === undefined ? {} : { [requestNames.answers]: request[requestNames.answers] }) };
}

export function createRunFactory(deps: RunnerDependencies) {
  async function plan(request: JsonObject): Promise<{ readonly plan: Plan; readonly request: ReturnType<typeof parsePlanRequest> }> {
    const parsed = parsePlanRequest({ ...planRequestOf(request), [requestNames.lists]: true });
    return { plan: await buildPlan(deps.corpus, parsed), request: parsed };
  }

  function fresh(id: string, owner: string, startToken: string | undefined, computed: { readonly plan: Plan; readonly request: ReturnType<typeof parsePlanRequest> }, projection: Readonly<Record<string, unknown>>): RunState {
    return {
      id, owner, ...(startToken === undefined ? {} : { start_token: startToken }), request: computed.request, plan: computed.plan, projection, status: statuses.paused, busy: false,
      reads: new Map(), selections: new Map(), lookups: new Map(), unions: new Map(), childReads: new Map(), ownReads: new Map(), gone: [], goneParents: new WeakMap(), unreadable: [], conversions: [], picked: new Map(), matched: new WeakMap(), kinFailures: new Map(), origins: deps.store.origins, unlisted: new WeakMap(), withheld: [], confirmed: new Map(), questions: [], notes: [], sent: false, tokens: new Map(), picks: [],
    };
  }

  return { plan, fresh };
}
