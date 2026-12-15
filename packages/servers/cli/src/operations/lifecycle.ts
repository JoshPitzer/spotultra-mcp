import type { ConfiguredOperation } from "./table.js";

type OperationStatus = "pending" | "failed" | "succeeded" | "unknown";

export interface OperationStatusClassifier {
  readonly status: ConfiguredOperation;
  readonly result: ConfiguredOperation;
  classify(body: unknown): OperationStatus;
}

export interface PollingPolicy {
  delay(): number;
}
