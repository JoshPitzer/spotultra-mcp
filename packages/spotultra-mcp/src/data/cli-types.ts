export interface CliDescriptor {
  readonly version: string;
  readonly capability_summary: string;
}

export interface RegisteredCli extends CliDescriptor {
  readonly launcher: string;
}
