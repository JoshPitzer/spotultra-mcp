import type { JsonObject } from "@spotultra/gateway-core";
import type { CorpusMessage, CorpusSettings } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import type { CorpusFailureReason, CorpusRetrievalCode, CorpusValues } from "./corpus-types.js";

export function classifyNpmFailure(settings: CorpusSettings, failure: NpmFailure): CorpusFailureReason {
  const reasons = dataConfig.corpus.reasons;
  const { access, network } = settings.failure_codes;
  if (failure.timed_out) return reasons.timeout as CorpusFailureReason;
  if (failure.code !== undefined && access.includes(failure.code)) return reasons.access as CorpusFailureReason;
  return (failure.code !== undefined && network.includes(failure.code) ? reasons.network : reasons.other) as CorpusFailureReason;
}

export class NpmUnavailable extends Error {}

export class NpmFailure extends Error {
  constructor(readonly output: string, readonly code: string | undefined, readonly timed_out: boolean) {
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
  constructor(override readonly key: CorpusRetrievalCode, values: CorpusValues, readonly failure: NpmFailure, details: JsonObject, readonly reason: CorpusFailureReason) {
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
