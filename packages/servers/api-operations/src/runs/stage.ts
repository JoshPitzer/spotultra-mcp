import { runsConfig } from "./config.js";
import type { FileRun, ReviewedStage } from "./types.js";

const phases = runsConfig.codes.phases;

export function clearStage(stage: ReviewedStage): void {
  delete stage.preparing;
  stage.reviewed = [];
  stage.approved.clear();
  stage.requestCounts.clear();
  stage.digest = "";
  stage.cursor = 0;
  stage.onceDone = false;
  stage.phase = phases.review;
}

export function clearFileStage(files: FileRun): void {
  clearStage(files);
  files.fileSample.length = 0;
  files.fileSampleBytes = 0;
  files.batchEnd = 0;
}
