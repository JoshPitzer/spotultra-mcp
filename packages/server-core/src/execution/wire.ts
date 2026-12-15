import type { LoadedOperationContract } from "../contracts/index.js";
import type { ResponseIntake } from "../lifecycle/index.js";

export interface ResponseOverlay extends ResponseIntake {
  readonly evidenceCheck?: boolean;
  readonly correlationHeader?: string;
  readonly headerTracked?: (status: number, headers: Readonly<Record<string, string>>) => boolean;
  readonly no_entity?: boolean;
  readonly media_types?: (status: number) => readonly string[] | undefined;
}

export function responseOverlay(contract: LoadedOperationContract): ResponseOverlay {
  const overlay = {
    ...(contract.recovery ? { correlationHeader: contract.recovery.header } : {}),
    ...(contract.transport?.empty_response ? { no_entity: true } : {}),
  };
  if (!contract.transport?.enforce_artifact_media_types) return overlay;
  return { ...overlay, media_types: (status) => contract.responseVariants.find((v) => v.status === status)?.privateArtifactOutput?.allowedMediaTypes };
}
