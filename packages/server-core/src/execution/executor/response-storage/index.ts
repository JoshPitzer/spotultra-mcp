import type { LifecycleResponse, LifecycleResult } from "../../../lifecycle/index.js";
import type { DownloadedFile } from "../../../ports/index.js";
import { declaresNoBody, isBinaryResponse } from "../../projection.js";
import type { ExecutorParts, SendPlan } from "../parts.js";
import { executorConfig } from "../config.js";
import { held, received, save, unreadableBody } from "./capture.js";
import { inline } from "./saved.js";
import type { ResponseTarget } from "./target.js";
import { declaresText, receivedText } from "./text.js";

export type { ResponseTarget } from "./target.js";

const { file_in_reply_max_bytes: fileInReplyMaxBytes, text_files: textFiles } = executorConfig.downloads;

function fitsReply(file: DownloadedFile): boolean {
  return file.bytes <= fileInReplyMaxBytes;
}

function parsedInReply(file: DownloadedFile): boolean {
  return fitsReply(file) && textFiles.some((rule) => !rule.raw && file.media_type.includes(rule.marker));
}

async function responseTarget(parts: ExecutorParts, plan: SendPlan, result: LifecycleResult): Promise<ResponseTarget | undefined> {
  const operation = plan.operation;
  if (result.contract) {
    const linked = await parts.resolver.load(parts.resolver.providerForPlane(result.contract.plane), result.contract.spotultraId);
    return { contract: result.contract, enums: linked.enums, status: result.response.status };
  }
  if (result.response_contract_status !== undefined) return { contract: operation.contract, enums: operation.enums, status: result.response_contract_status };
  if (result.pages_fetched !== undefined) return { contract: operation.contract, enums: operation.enums, status: result.response.status };
  return undefined;
}

export interface StoredResponse {
  readonly target?: ResponseTarget;
  readonly file?: DownloadedFile;
  readonly pages?: readonly DownloadedFile[];
  readonly set_aside?: DownloadedFile;
  readonly lines?: number;
  readonly body: unknown;
}

async function setAside(parts: ExecutorParts, plan: SendPlan, target: ResponseTarget, response: LifecycleResponse, signal?: AbortSignal): Promise<StoredResponse> {
  const body = response.body instanceof ReadableStream ? await received(response, response.body, signal) : held(response);
  if (body === undefined) return { target, body: null };
  const file = await save(parts, plan, target, { ...response, body }, signal);
  return { target, set_aside: file, body: await inline(parts, file, signal) };
}

export async function store(parts: ExecutorParts, plan: SendPlan, result: LifecycleResult, signal?: AbortSignal, pages: readonly DownloadedFile[] = []): Promise<StoredResponse> {
  const target = await responseTarget(parts, plan, result);
  if (!target) return { body: result.response.body };
  if (declaresNoBody(target.contract, target.status)) return setAside(parts, plan, target, result.response, signal);
  const binary = isBinaryResponse(target.contract, target.status);
  if (!binary && !(result.response.body instanceof ReadableStream)) return { target, pages, body: result.response.body };
  const file = await save(parts, plan, target, result.response, signal);
  if (declaresText(target.contract.responseVariants.find((candidate) => candidate.status === target.status))) return { target, file, ...await receivedText(parts.input.downloads, file, fitsReply(file), signal) };
  if (binary) return { target, file, body: parsedInReply(file) ? await inline(parts, file, signal) : undefined };
  const body = await inline(parts, file, signal);
  if (body === undefined && textFiles.some((rule) => !rule.raw && file.media_type.includes(rule.marker))) throw unreadableBody(result.response, file);
  return { target, file, body };
}
