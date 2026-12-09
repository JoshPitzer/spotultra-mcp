export interface SpoolWriter {
  readonly path: string;
  write(bytes: Uint8Array): Promise<void>;
  end(): Promise<void>;
  discard(): Promise<void>;
}

export type { SpooledFacts } from "@spotultra/gateway-core";
