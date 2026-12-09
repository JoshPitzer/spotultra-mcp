export interface SpoolWriter {
  readonly path: string;
  write(bytes: Uint8Array): Promise<void>;
  end(): Promise<void>;
  discard(): Promise<void>;
}

export interface SpooledFacts {
  readonly characters: number;
  readonly bytes: number;
  readonly sha256: string;
}
