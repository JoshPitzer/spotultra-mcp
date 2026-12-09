import type { JsonObject } from "@spotultra/gateway-core";
import type { CorpusMessage, CorpusSettings } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import type { CorpusGitFailureReason, CorpusValues } from "./corpus-types.js";

export function classifyGitFailure(settings: CorpusSettings, output: string, timedOut: boolean): CorpusGitFailureReason {
  const reasons = dataConfig.corpus.reasons;
  return (timedOut ? reasons.timeout : ([reasons.access, reasons.network] as ("access" | "network")[]).find((name) => settings.failure_output[name].some((text) => output.includes(text))) ?? reasons.other) as CorpusGitFailureReason;
}

export class GitUnavailable extends Error {}

export class GitFailure extends Error {
  constructor(readonly output: string, readonly timed_out: boolean, readonly reason: CorpusGitFailureReason = timed_out ? dataConfig.corpus.reasons.timeout as CorpusGitFailureReason : dataConfig.corpus.reasons.other as CorpusGitFailureReason) {
    super(output);
  }
}

export class CorpusRefusal extends Error {
  constructor(readonly key: CorpusMessage, readonly values: CorpusValues, readonly details: JsonObject = {}) {
    super(key);
  }

  withDetails(details: JsonObject): CorpusRefusal {
    return new CorpusRefusal(this.key, this.values, details);
  }
}

export class CorpusRetrievalFailure extends CorpusRefusal {
  constructor(override readonly key: "retrieve_failed" | "fetch_failed" | "check_failed", values: CorpusValues, readonly failure: GitFailure, details: JsonObject = {}, readonly reason: CorpusGitFailureReason = failure.reason) {
    super(key, values, details);
  }

  override withDetails(details: JsonObject): CorpusRetrievalFailure {
    return new CorpusRetrievalFailure(this.key, this.values, this.failure, details, this.reason);
  }
}

export function filesystemFailure(error: unknown, stage: string, paths: JsonObject): CorpusRefusal | undefined {
  if (!(error instanceof Error)) return undefined;
  const { code, syscall } = error as NodeJS.ErrnoException;
  const policy = dataConfig.corpus.filesystem;
  if (typeof code !== "string" || !new RegExp(policy.code_pattern.source, policy.code_pattern.flags).test(code)) return undefined;
  const operation = typeof syscall === "string" && new RegExp(policy.operation_pattern.source, policy.operation_pattern.flags).test(syscall) ? syscall : policy.operation;
  return new CorpusRefusal("filesystem_failed", { stage, operation, code }, {
    stage, operation, filesystem_code: code, ...paths,
  });
}
