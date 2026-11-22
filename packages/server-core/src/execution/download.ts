export interface WatchedBody {
  readonly stream: ReadableStream<Uint8Array>;
  failed(): boolean;
}

export function watchBody(source: ReadableStream<Uint8Array>): WatchedBody {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let broken = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      reader ??= source.getReader();
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try { chunk = await reader.read(); } catch (error) { broken = true; throw error; }
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
    cancel: (reason) => (reader ?? source).cancel(reason),
  }, { highWaterMark: 0 });
  return { stream, failed: () => broken };
}
