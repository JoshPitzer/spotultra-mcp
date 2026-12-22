import type { InvocationContext, UpstreamToolRequest } from "../ports/index.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";
import { operationKey } from "./links.js";
import { decision, writeKey, type UncertainWrites } from "./uncertain.js";

export type WriteOutcome = "answered" | "refused" | "unknown";

const { unknown, refused } = executionConfig.invoke.write_outcomes;

interface RecordedReply<T> {
  readonly reply: T;
  readonly retry_question?: string;
  readonly retry_confirmation?: string;
  readonly write_journal_error?: Readonly<Record<string, unknown>>;
}

export interface WriteRecord {
  send<T>(request: UpstreamToolRequest, context: InvocationContext, approval: string | undefined, dispatch: () => Promise<T>, outcomeOf: (reply: T) => WriteOutcome): Promise<RecordedReply<T>>;
  close(): void;
}

export function createRecordedWrites(uncertain: Pick<UncertainWrites, "get" | "begin" | "settle" | "close">): WriteRecord {
  function settled(context: InvocationContext, key: string, attempt: string, keep: boolean): Omit<RecordedReply<unknown>, "reply"> {
    try { uncertain.settle(context, key, attempt, keep); }
    catch (error) {
      if (!(error instanceof OperationExecutorError)) throw error;
      return { write_journal_error: { code: error.code, ...error.details } };
    }
    if (!keep) return {};
    const { message: _message, ...retry } = decision({ token: attempt, active: false });
    return retry;
  }
  return Object.freeze<WriteRecord>({
    async send(request, context, approval, dispatch, outcomeOf) {
      const key = writeKey(operationKey(request.server, request.tool), request.arguments);
      const earlier = uncertain.get(context, key) !== undefined;
      const attempt = uncertain.begin(context, key, approval);
      let reply;
      let outcome: WriteOutcome;
      try {
        reply = await dispatch();
        outcome = outcomeOf(reply);
      } catch (error) {
        settled(context, key, attempt, true);
        throw error;
      }
      return { reply, ...settled(context, key, attempt, outcome === unknown || outcome === refused && earlier) };
    },
    close: () => uncertain.close(),
  });
}
