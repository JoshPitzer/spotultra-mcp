import { digestHex, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { FileRun, PendingWrite, ReviewedStage, ReviewedWrite, RunItem } from "./types.js";
import { filesIn } from "./view.js";

const { codes, limits } = runsConfig;
const phases = codes.phases;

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

export function reviewWrite(write: PendingWrite, item: RunItem, records: boolean, setStep: string | undefined, changedFile: () => Error, targetProof: () => string): ReviewedWrite {
  const display = write.composed.display;
  const files = filesIn(display.body);
  if (!records && write.composed.review_sha256 === undefined) throw changedFile();
  if (!records && write.step === setStep && !files.some((file) => file.file === item.identity && file.bytes === (item.record as { readonly bytes: number }).bytes)) {
    throw changedFile();
  }
  const { method, url, headers, body } = display;
  const preview = { ...(body === undefined ? {} : { body }), ...(isObject(headers) && Object.keys(headers).length ? { headers } : {}) };
  const request = {
    method: method as JsonValue, url: url as JsonValue,
    ...(Buffer.byteLength(JSON.stringify(preview)) <= (records ? limits.record_batch.review_preview_bytes : limits.file_batch.review_preview_bytes) ? preview as JsonObject : { preview_omitted: true }),
  };
  return {
    step: write.step, item: write.item, sha256: write.composed.sha256, review_sha256: write.composed.review_sha256 ?? write.composed.sha256,
    request, files, ...(records ? { targetProof: targetProof() } : {}), ...(write.after === undefined ? {} : { after: write.after }), ...(write.accepted_only === undefined ? {} : { accepted_only: write.accepted_only }),
  };
}

export function addReview(files: FileRun | undefined, stage: ReviewedStage, key: string, write: ReviewedWrite): void {
  stage.reviewed.push(write);
  stage.approved.set(key, write);
  stage.requestCounts.set(write.step, (stage.requestCounts.get(write.step) ?? 0) + 1);
  stage.digest = digestHex(JSON.stringify([stage.digest, key, write.review_sha256, write.after ?? null, ...(write.targetProof === undefined ? [] : [write.targetProof])]));
  if (files === undefined) return;
  const max = limits.file_batch.confirmation_files_bytes;
  for (const file of write.files) {
    if (files.fileSampleBytes >= max) break;
    files.fileSampleBytes += Buffer.byteLength(JSON.stringify(file)) + 1;
    if (files.fileSampleBytes < max) files.fileSample.push({ step: write.step, file });
  }
}
