import type { RunStatusPort } from "./lifecycle-contracts.js";
import { clearStage, clearFileStage } from "./stage.js";
import type { ReviewCapability, StateView, StageProgress, RunItemView } from "./state.js";
import { RecordProgress } from "./progress.js";
import { canonicalJson } from "@spotultra/server-core";
import { bindings } from "../planning/execution-contract.js";
import { RunStop } from "./run-errors.js";
import { targetScope, selectionRefs, recordOrigin, runsOnce, planStep } from "./run-facts.js";
import { executionConfig, interleave, runningDigest, randomHex, shared, digestHex, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { FileRun, RecordRun, PendingWrite, ReviewedStage, ReviewedWrite } from "./types.js";
import { targetsOf } from "./target-evidence.js";
import { filesIn } from "./file-evidence.js";


const { codes, limits, members, texts } = runsConfig;
const phases = codes.phases;
const statuses = codes.statuses;
const stops = codes.stop_reasons;
const errorMembers = members.error;

export class RunReview {
  constructor(private readonly run: ReviewCapability, private readonly lifecycle: RunStatusPort, private readonly now: () => number, private readonly recordsFor: (ref: string, item: RunItemView) => readonly unknown[], private readonly nonce = () => randomHex(limits.random_bytes)) {}

  private owned(stage: StateView<ReviewedStage>): ReviewedStage { return stage as ReviewedStage; }

  reset(stage: StateView<ReviewedStage>): void { clearStage(this.owned(stage)); }
  resetFile(stage: StateView<FileRun>): void { clearFileStage(stage as FileRun); }
  forgetConfirmed(key: string): void { this.run.confirmed.delete(key); }
  clearApproved(stage: StateView<ReviewedStage>): void { this.owned(stage).approved.clear(); }
  restoreApproved(stage: StateView<ReviewedStage>, key: string, write: ReviewedWrite): void { this.owned(stage).approved.set(key, write); }
  dropApproved(stage: StateView<ReviewedStage>, key: string): void { this.owned(stage).approved.delete(key); }
  preparing(stage: StateView<ReviewedStage>, key: string): void { this.owned(stage).preparing = { key, state: {} }; }
  prepared(stage: StateView<ReviewedStage>): void { delete this.owned(stage).preparing; }

  private recordOriginProof(record: unknown): unknown {
    const found = recordOrigin(this.run, record);
    const outside = record !== null && typeof record === "object" ? this.run.unlisted.get(record) : undefined;
    return [found === undefined ? null : [found.group, found.operation, found.key, found.writes], outside ?? null];
  }

  private recordTargetProof(item: RunItemView): string {
    return digestHex(canonicalJson([
      ...(targetScope(item) ?? []),
      item.name, item.identity ?? null, item.outer?.identity ?? null, this.recordOriginProof(item.outer?.record),
      item.batch?.identities ?? [], (item.batch?.records ?? [item.record]).map((record) => this.recordOriginProof(record)),
      item.withheld ?? null,
      ...item.batches === undefined ? [] : [[...item.batches].map(([ref, selection]) => [ref, selection.identities, selection.records.map((record) => this.recordOriginProof(record))])],
    ]));
  }

  requestTargetProof(step: string, item: RunItemView): string {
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

  recordStage(items: readonly RunItemView[]): StageProgress<RecordRun> {
    const evidence = runningDigest();
    const targetItems = new Map<number, RunItemView>();
    let offset = 0;
    const starts = new Map<string, number>();
    let total = 0;
    for (const ref of selectionRefs(this.run)) {
      starts.set(ref, total);
      total += this.run.selections.get(ref)?.records.length ?? 0;
    }
    let previous: string | undefined;
    for (const item of items) {
      evidence.update(Buffer.from(this.recordTargetProof(item)));
      if (item.setRef !== previous) {
        previous = item.setRef;
        offset = 0;
      }
      if (item.batches !== undefined) {
        for (const [ref, selection] of item.batches) {
          for (const index of selection.indices ?? selection.records.map((record) => this.run.selections.get(ref)?.records.indexOf(record) ?? -1)) {
            if (index >= 0) targetItems.set((starts.get(ref) ?? 0) + index, item);
          }
        }
        continue;
      }
      const setStart = item.setRef === undefined ? 0 : starts.get(item.setRef)!;
      if (item.batch === undefined) targetItems.set(setStart + offset, item);
      else for (const index of item.batch.indices ?? item.batch.records.map((_, at) => offset + at)) targetItems.set(setStart + index, item);
      offset += item.batch?.records.length ?? 1;
    }
    for (const entry of this.run.withheld) evidence.update(Buffer.from(canonicalJson(entry)));
    return { phase: phases.review, cursor: 0, onceDone: false, nextWriteAt: 0, reviewed: [], approved: new Map(), requestCounts: new Map(), digest: "", evidence: evidence.hex(), targetItems, progress: new RecordProgress() };
  }

  confirm(pending: readonly PendingWrite[]): void {
    const outside = [...this.run.selections.values()].flatMap((selection) => selection.outside_list ?? []).map((entry) => [entry.list, entry.id, entry.proven_by.operation]);
    const bound = [pending.map((write) => [write.step, write.item, write.composed.sha256, write.composed.review_sha256 ?? null, write.accepted_only ?? false, write.after ?? null, ...(write.pending_values === undefined ? [] : [write.pending_values])]), this.run.withheld.map((entry) => entry.id), [...this.run.kinFailures.keys()].sort(), ...(outside.length ? [outside] : [])];
    this.issue(bound, (this.run.items ?? []).filter((item) => item.withheld === undefined).length, pending);
  }

  confirmReviewed(stage: StateView<ReviewedStage>): void {
    const bound = [stage.digest, stage.reviewed.length, ...(this.run.recordRun === undefined ? [] : [this.run.recordRun.evidence, this.recordProofs()])];
    const eligible = this.run.recordRun === undefined ? this.run.items?.length ?? 0 : this.run.items?.filter((item) => item.withheld === undefined).length ?? 0;
    this.issue(bound, eligible, [], stage.reviewed);
  }

  private issue(binding: readonly unknown[], eligible: number, writes: readonly PendingWrite[], reviewed?: readonly ReviewedWrite[]): void {
    const targets = runningDigest();
    for (const [key, selection] of this.run.selections) {
      targets.update(Buffer.from(canonicalJson([key, selection.read.complete, selection.read.first_page_only, selection.read.stop, selection.read.in_kind, selection.read.parents, selection.excluded, selection.outside_list, selection.undecided, selection.unreadable, selection.gone, selection.child_reads])));
      const step = this.run.plan.steps.find((candidate) => candidate.key === key);
      const shown = targetsOf(this.run, step, selection);
      for (const [i, record] of selection.records.entries()) {
        targets.update(Buffer.from(canonicalJson([selection.identities[i], selection.names[i], shown.get(record), this.recordOriginProof(record)])));
      }
    }
    const canSkip = this.run.on_failure === undefined && eligible > 1 && (reviewed ?? writes).some((write) => !runsOnce(this.run, write.step));
    const evidence = digestHex(canonicalJson([this.run.id, this.run.owner, this.run.plan.plan_sha256, this.run.on_failure ?? null, canSkip, targets.hex(), ...binding]));
    let approval = this.run.previousApproval;
    if (!approval || approval.evidence !== evidence) {
      const bound = [evidence, this.nonce()];
      const passing = digestHex(JSON.stringify([...bound, limits.skip_failures.digest_marker]));
      approval = { evidence, digest: this.run.on_failure === undefined ? digestHex(JSON.stringify(bound)) : passing, ...(canSkip ? { skip_digest: passing } : {}) };
    }
    this.run.confirmation = {
      ...approval, recheckAfter: this.now() + limits.review_recheck_ms, writes, ...(reviewed === undefined ? {} : { reviewed }),
    };
    this.lifecycle.status(statuses.needs_confirmation);
  }

  changedReview(step: string, item: RunItemView): RunStop {
    if (this.run.fileRun !== undefined) return this.changedFile(step, item);
    const operation = planStep(this.run, step)?.operation ?? "";
    return new RunStop(stops.compose_refused, interleave(texts.record_review_changed, [operation, item.name]), undefined, undefined, { operation, record: item.name });
  }

  private changedFile(step: string, item: RunItemView): RunStop {
    const operation = planStep(this.run, step)?.operation ?? "";
    const message = executionConfig.files.messages.changed;
    return new RunStop(stops.compose_refused, interleave(texts.file_changed_for, [message, operation, item.name]), undefined, undefined, { operation, record: item.name, error: { [errorMembers.code]: shared.codes.file_changed, [errorMembers.message]: message } });
  }

  reviewWrite(write: PendingWrite, item: RunItemView, records: boolean): ReviewedWrite {
    const display = write.shown ?? write.composed.display;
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
      request, files, ...(write.pending_values === undefined ? {} : { pending_values: write.pending_values }), ...(records ? { targetProof: this.requestTargetProof(write.step, item) } : {}), ...(write.after === undefined ? {} : { after: write.after }), ...(write.accepted_only === undefined ? {} : { accepted_only: write.accepted_only }),
    };
  }

  addReview(view: StateView<ReviewedStage>, key: string, write: ReviewedWrite): void {
    const stage = this.owned(view);
    stage.reviewed.push(write);
    stage.approved.set(key, write);
    stage.requestCounts.set(write.step, (stage.requestCounts.get(write.step) ?? 0) + 1);
    stage.digest = digestHex(JSON.stringify([stage.digest, key, write.review_sha256, write.after ?? null, write.accepted_only ?? false, ...(write.targetProof === undefined ? [] : [write.targetProof]), ...(write.pending_values === undefined ? [] : [write.pending_values])]));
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
