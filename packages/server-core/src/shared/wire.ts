export interface BodyFile {
  readonly location: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly written: string;
  readonly fill?: Readonly<Record<string, string>>;
  readonly wire_bytes: number;
  readonly block_sha256?: readonly string[];
  readonly spooled?: true;
  readonly characters?: number;
  readonly placeholders?: number;
}

export interface StreamedBody {
  readonly parts: readonly (Uint8Array | BodyFile)[];
  readonly bytes: number;
}

export interface SqlTokenFill {
  readonly overhead: number;
  readonly limit: number;
}

export interface SqlTokenRequest {
  readonly fills: readonly SqlTokenFill[];
}
