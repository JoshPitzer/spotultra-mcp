import type { LoadedOperationContract } from "../contracts/index.js";
import type { LifecycleDispatch, LifecycleRequest, ResponseIntake, TrackingDispatch, TrackingRead } from "../lifecycle/index.js";
import { shared } from "../shared/config.js";

export interface ResponseOverlay extends ResponseIntake {
  readonly evidenceCheck?: boolean;
  readonly correlationHeader?: string;
  readonly headerTracked?: (status: number, headers: Readonly<Record<string, string>>) => boolean;
  readonly no_entity?: boolean;
  readonly accept_declared?: boolean;
  readonly media_types?: (status: number) => readonly string[] | undefined;
}

function isAccept(name: string): boolean {
  return name.toLowerCase() === shared.http.headers.accept;
}

function declaresAccept(contract: LoadedOperationContract): boolean {
  return contract.headerParameters?.members.some((member) => isAccept(member.name)) === true;
}

export function responseOverlay(contract: LoadedOperationContract): ResponseOverlay {
  const overlay = {
    ...(contract.recovery ? { correlationHeader: contract.recovery.header } : {}),
    ...(contract.transport?.empty_response ? { no_entity: true } : {}),
    ...(declaresAccept(contract) ? { accept_declared: true } : {}),
  };
  if (!contract.transport?.enforce_artifact_media_types) return overlay;
  return { ...overlay, media_types: (status) => contract.responseVariants.find((v) => v.status === status)?.privateArtifactOutput?.allowedMediaTypes };
}

export function resultAccept(contract: LoadedOperationContract, first: LifecycleRequest, result: TrackingRead, dispatch: LifecycleDispatch): TrackingDispatch {
  if (!declaresAccept(contract)) return dispatch;
  const accept = Object.fromEntries(Object.entries(first.headers).filter(([name]) => isAccept(name)));
  return (request, signal, intake, read) => {
    if (read !== result) return dispatch(request, signal, intake);
    const overlay: ResponseOverlay = { ...intake, accept_declared: true };
    return dispatch({ ...request, headers: { ...request.headers, ...accept } }, signal, overlay);
  };
}
