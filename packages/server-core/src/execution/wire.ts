import type { LoadedOperationContract } from "../contracts/index.js";
import type { ResponseIntake } from "../lifecycle/index.js";

export interface ResponseOverlay extends ResponseIntake {
  readonly evidenceCheck?: boolean;
  readonly headerTracked?: (status: number, headers: Readonly<Record<string, string>>) => boolean;
  readonly no_entity?: boolean;
  readonly media_types?: (status: number) => readonly string[] | undefined;
}

export function responseOverlay(contract: LoadedOperationContract): ResponseOverlay {
  if (contract.transport?.empty_response) return { no_entity: true };
  if (!contract.transport?.enforce_artifact_media_types) return {};
  return { media_types: (status) => contract.responseVariants.find((v) => v.status === status)?.privateArtifactOutput?.allowedMediaTypes };
}
