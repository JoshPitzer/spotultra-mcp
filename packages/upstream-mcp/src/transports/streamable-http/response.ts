import { contractsConfig, GatewayError } from "@spotultra/gateway-core";
import { lifecycleConfig } from "../../lifecycle/config.js";
import { streamableHttpConfig } from "./config.js";

const { codes, messages } = streamableHttpConfig.errors;
const { headers: headerNames } = streamableHttpConfig.http;
const cancelled = lifecycleConfig.errors.codes.cancelled;
const abortEvent = contractsConfig.platform.events.abort;

export function streamingResponse(response: Response, signal: AbortSignal): Response {
  if (response.body === null) {
    return response;
  }
  const reader = response.body.getReader();
  let closed = false;
  let onAbort: (() => void) | undefined;
  const finish = (): void => {
    closed = true;
    if (onAbort !== undefined) signal.removeEventListener(abortEvent, onAbort);
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      onAbort = () => {
        if (closed) return;
        finish();
        void reader.cancel().catch(() => undefined);
        controller.error(new GatewayError(cancelled, messages.response_cancelled));
      };
      signal.addEventListener(abortEvent, onAbort, { once: true });
      if (signal.aborted) onAbort();
    },
    async pull(controller) {
      if (closed) return;
      try {
        const next = await reader.read();
        if (closed) return;
        if (next.done) {
          finish();
          reader.releaseLock();
          controller.close();
          return;
        }
        controller.enqueue(next.value);
      } catch {
        if (!closed) {
          finish();
          controller.error(new GatewayError(codes.response_failed, messages.response_failed));
        }
      }
    },
    async cancel() {
      finish();
      await reader.cancel().catch(() => undefined);
    },
  });
  const headers = new Headers(response.headers);
  headers.delete(headerNames.content_length);
  headers.delete(headerNames.content_encoding);
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}
