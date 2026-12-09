import type { ReviewedStage, StateView } from "./types.js";

export interface StagePreparationPort {
  preparing(stage: StateView<ReviewedStage>, key: string): void;
  prepared(stage: StateView<ReviewedStage>): void;
}
