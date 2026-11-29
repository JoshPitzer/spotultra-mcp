import { canonicalJson } from "@spotultra/server-core";
import { bindings } from "../planning/index.js";
import { RunStop } from "./run-errors.js";
import { targetScope, recordOrigin, runsOnce, planStep } from "./run-facts.js";
import { executionConfig, runningDigest, shared, digestHex, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { FileRun, RecordRun, RunState, PendingWrite, ReviewedStage, ReviewedWrite, RunItem } from "./types.js";
import { filesIn } from "./file-evidence.js";

const { codes, limits, members, texts } = runsConfig;
const phases = codes.phases;
const statuses = codes.statuses;
const stops = codes.stop_reasons;
const errorMembers = members.error;

export function clearStage(stage: ReviewedStage): void {
  delete stage.preparing;
  stage.reviewed = [];
  stage.approved.clear();
  stage.requestCounts.clear();
  stage.digest = "";
  stage.cursor = 0;
  stage.phase = phases.review;
}

export function clearFileStage(files: FileRun): void {
  clearStage(files);
  files.fileSample.length = 0;
  files.fileSampleBytes = 0;
  files.batchEnd = 0;
}

export class RunReview {
  constructor(private readonly run: RunState, private readonly now: () => number, private readonly recordsFor: (ref: string, item: RunItem) => readonly unknown[]) {}

  private recordOriginProof(record: unknown): unknown {
    const found = recordOrigin(this.run, record);
    const outside = record !== null && typeof record === "object" ? this.run.unlisted.get(record) : undefined;
    return [found === undefined ? null : [found.group, found.operation, found.key, found.writes], outside ?? null];
  }

  private recordTargetProof(item: RunItem): string {
    return digestHex(canonicalJson([
      ...(targetScope(item) ?? []),
      item.name, item.identity ?? null, item.outer?.identity ?? null, this.recordOriginProof(item.outer?.record),
      item.batch?.identities ?? [], (item.batch?.records ?? [item.record]).map((record) => this.recordOriginProof(record)),
      item.withheld ?? null,
    ]));
  }

  requestTargetProof(step: string, item: RunItem): string {
    const proof = runningDigest();
    proof.update(Buffer.from(this.recordTargetProof(item)));
    for (const input of this.run.plan.inputs) {
      if (input.step !== step) continue;
      const ref = input.binding?.kind === bindings.context ? input.binding.ref : input.ref;
      for (const record of this.recordsFor(ref, item)) proof.update(Buffer.from(canonicalJson([ref, this.recordOriginProof(record)])));
    }
    return proof.hex();
  }

  private recordProofs(): string {
    const proof = runningDigest();
    for (const [key, selection] of this.run.selections) {
      proof.update(Buffer.from(canonicalJson([key, selection.read.complete])));
      for (const report of selection.read.in_kind ?? []) proof.update(Buffer.from(canonicalJson(report)));
      for (const entry of selection.unverified ?? []) proof.update(Buffer.from(canonicalJson(entry)));
      for (const outside of selection.outside_list ?? []) proof.update(Buffer.from(canonicalJson(outside)));
    }
    for (const key of this.run.kinFailures.keys()) proof.update(Buffer.from(canonicalJson(key)));
    return proof.hex();
  }

  recordStage(items: readonly RunItem[]): RecordRun {
    const evidence = runningDigest();
    const targetItems = new Map<number, RunItem>();
    let offset = 0;
    const starts = new Map<string, number>();
    let total = 0;
    for (const set of this.run.plan.sets ?? []) {
      starts.set(set.ref, total);
      total += this.run.selections.get(set.ref)?.records.length ?? 0;
    }
    let previous: string | undefined;
    for (const item of items) {
      evidence.update(Buffer.from(this.recordTargetProof(item)));
      if (item.setRef !== previous) {
        previous = item.setRef;
        offset = 0;
      }
      const setStart = item.setRef === undefined ? 0 : starts.get(item.setRef)!;
      if (item.batch === undefined) targetItems.set(setStart + offset, item);
      else for (const index of item.batch.indices ?? item.batch.records.map((_, at) => offset + at)) targetItems.set(setStart + index, item);
      offset += item.batch?.records.length ?? 1;
    }
    for (const entry of this.run.withheld) evidence.update(Buffer.from(canonicalJson(entry)));
    return { phase: phases.review, cursor: 0, onceDone: false, nextWriteAt: 0, reviewed: [], approved: new Map(), requestCounts: new Map(), digest: "", evidence: evidence.hex(), targetItems, changedItems: new Set() };
  }

  confirm(pending: readonly PendingWrite[]): void {
    const outside = [...this.run.selections.values()].flatMap((selection) => selection.outside_list ?? []).map((entry) => [entry.list, entry.id, entry.proven_by.operation]);
    const bound = [pending.map((write) => [write.step, write.item, write.composed.sha256, write.after ?? null]), this.run.withheld.map((entry) => entry.id), [...this.run.kinFailures.keys()].sort(), ...(outside.length ? [outside] : [])];
    this.issue(() => bound, (this.run.items ?? []).filter((item) => item.withheld === undefined).length, pending);
  }

  confirmReviewed(stage: ReviewedStage): void {
    const bound = (expires: number) => [stage.digest, stage.reviewed.length, expires, ...(this.run.recordRun === undefined ? [] : [this.run.recordRun.evidence, this.recordProofs()])];
    const eligible = this.run.recordRun === undefined ? this.run.items?.length ?? 0 : this.run.items?.filter((item) => item.withheld === undefined).length ?? 0;
    this.issue(bound, eligible, [], stage.reviewed);
  }

  private issue(binding: (expires: number) => readonly unknown[], eligible: number, writes: readonly PendingWrite[], reviewed?: readonly ReviewedWrite[]): void {
    const expires = this.now() + limits.confirmation_ttl_ms;
    const bound = [this.run.id, this.run.owner, this.run.plan.plan_sha256, ...binding(expires)];
    const canSkip = this.run.on_failure === undefined && eligible > 1 && (reviewed ?? writes).some((write) => !runsOnce(this.run, write.step));
    const passing = digestHex(JSON.stringify([...bound, limits.skip_failures.digest_marker]));
    this.run.confirmation = {
      digest: this.run.on_failure === undefined ? digestHex(JSON.stringify(bound)) : passing,
      expires, writes, ...(reviewed === undefined ? {} : { reviewed }),
      ...(canSkip ? { skip_digest: passing } : {}),
    };
    this.run.status = statuses.needs_confirmation;
  }

  changedReview(step: string, item: RunItem): RunStop {
    if (this.run.recordRun === undefined) return this.changedFile(step, item);
    return new RunStop(stops.compose_refused, texts.record_review_changed, undefined, undefined, { operation: planStep(this.run, step)?.operation ?? "", record: item.name });
  }

  private changedFile(step: string, item: RunItem): RunStop {
    const operation = planStep(this.run, step)?.operation ?? "";
    const message = executionConfig.files.messages.changed;
    return new RunStop(stops.compose_refused, message, undefined, undefined, { operation, record: item.name, error: { [errorMembers.code]: shared.codes.file_changed, [errorMembers.message]: message } });
  }

  reviewWrite(write: PendingWrite, item: RunItem, records: boolean): ReviewedWrite {
    const display = write.composed.display;
    const files = filesIn(display.body);
    if (!records && write.composed.review_sha256 === undefined) throw this.changedFile(write.step, item);
    if (!records && write.step === this.run.plan.set?.step && !files.some((file) => file.file === item.identity && file.bytes === (item.record as { readonly bytes: number }).bytes)) {
      throw this.changedFile(write.step, item);
    }
    const { method, url, headers, body } = display;
    const preview = { ...(body === undefined ? {} : { body }), ...(isObject(headers) && Object.keys(headers).length ? { headers } : {}) };
    const request = {
      method: method as JsonValue, url: url as JsonValue,
      ...(Buffer.byteLength(JSON.stringify(preview)) <= (records ? limits.record_batch.review_preview_bytes : limits.file_batch.review_preview_bytes) ? preview as JsonObject : { preview_omitted: true }),
    };
    return {
      step: write.step, item: write.item, sha256: write.composed.sha256, review_sha256: write.composed.review_sha256 ?? write.composed.sha256,
      request, files, ...(records ? { targetProof: this.requestTargetProof(write.step, item) } : {}), ...(write.after === undefined ? {} : { after: write.after }), ...(write.accepted_only === undefined ? {} : { accepted_only: write.accepted_only }),
    };
  }

  addReview(stage: ReviewedStage, key: string, write: ReviewedWrite): void {
    stage.reviewed.push(write);
    stage.approved.set(key, write);
    stage.requestCounts.set(write.step, (stage.requestCounts.get(write.step) ?? 0) + 1);
    stage.digest = digestHex(JSON.stringify([stage.digest, key, write.review_sha256, write.after ?? null, ...(write.targetProof === undefined ? [] : [write.targetProof])]));
    const files = this.run.fileRun;
    if (files === undefined) return;
    const max = limits.file_batch.confirmation_files_bytes;
    for (const file of write.files) {
      if (files.fileSampleBytes >= max) break;
      files.fileSampleBytes += Buffer.byteLength(JSON.stringify(file)) + 1;
      if (files.fileSampleBytes < max) files.fileSample.push({ step: write.step, file });
    }
  }
}
