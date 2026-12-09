export type OperationStatus = "pending" | "failed" | "succeeded" | "unknown";

export interface OperationStatusClassifier {
  classify(body: unknown): OperationStatus;
}

export interface PollingPolicy {
  delay(): number;
}
