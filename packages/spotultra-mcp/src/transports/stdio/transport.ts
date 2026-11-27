import type { Readable, Writable } from "node:stream";
import { isJSONRPCErrorResponse, isJSONRPCRequest, isJSONRPCResultResponse, parseJSONRPCMessage, type JSONRPCMessage, type Transport } from "@modelcontextprotocol/server";
import type { Spool } from "../../data/spool.js";
import { stdioConfig } from "./config.js";
import { createLineReader, type LineReader, type LineReaderSettings } from "./reader.js";

const { messages, events, carried, line_end: lineEnd } = stdioConfig.reader;

function member(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const name of path) current = current !== null && typeof current === "object" && !Array.isArray(current) ? (current as Record<string, unknown>)[name] : undefined;
  return current;
}

export class SpoolingStdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private readonly reader: LineReader;
  private queue: Promise<void> = Promise.resolve();
  private started = false;
  private closed = false;

  constructor(private readonly stdin: Readable, private readonly stdout: Writable, private readonly spool: Spool | undefined, settings: LineReaderSettings, private readonly gatewayTool: string) {
    this.reader = createLineReader(settings, async () => spool?.open());
  }

  private readonly ondata = (chunk: Buffer): void => {
    this.stdin.pause();
    this.queue = this.queue.then(() => this.take(chunk)).finally(() => { if (!this.closed) this.stdin.resume(); });
  };

  private readonly onstdinerror = (error: Error): void => { this.onerror?.(error); };

  private readonly onstdouterror = (error: Error): void => {
    if (this.closed) return;
    this.onerror?.(error);
    void this.close().catch(() => undefined);
  };

  private readonly onstdinclose = (): void => { void this.queue.then(() => this.close()).catch(() => undefined); };

  private async remove(paths: readonly string[]): Promise<void> {
    if (paths.length) await this.spool?.remove(paths);
  }

  private async carriedOnly(value: unknown, spooled: readonly string[]): Promise<readonly string[]> {
    if (!spooled.length || this.spool === undefined) return spooled;
    const spool = this.spool;
    const candidates = new Set(spooled);
    for (const path of [carried.name, [carried.method_member]]) {
      const named = member(value, path);
      const owner = member(value, path.slice(0, path.length - 1));
      if (typeof named !== "string" || !candidates.has(named) || owner === null || typeof owner !== "object") continue;
      candidates.delete(named);
      (owner as Record<string, unknown>)[path[path.length - 1]!] = await spool.take(named);
    }
    const region = member(value, carried.name) === this.gatewayTool && member(value, [carried.method_member]) === carried.method ? member(value, carried.arguments) : undefined;
    const kept: string[] = [];
    const walk = async (entry: unknown, inside: boolean): Promise<unknown> => {
      if (typeof entry === "string") {
        if (!candidates.has(entry)) return entry;
        candidates.delete(entry);
        if (inside) { kept.push(entry); return entry; }
        return spool.take(entry);
      }
      if (entry === null || typeof entry !== "object") return entry;
      const within = inside || entry === region;
      const container = entry as Record<string, unknown>;
      for (const key of Object.keys(container)) container[key] = await walk(container[key], within);
      return entry;
    };
    await walk(value, false);
    await spool.remove([...candidates]);
    return kept;
  }

  private async take(chunk: Buffer): Promise<void> {
    let lines;
    try { lines = await this.reader.push(chunk); }
    catch (error) {
      await this.reader.clear().catch(() => undefined);
      this.onerror?.(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    for (const line of lines) {
      if (this.closed) { await this.remove(line.spooled); continue; }
      let message: JSONRPCMessage;
      let spooled: readonly string[] = line.spooled;
      try {
        if (!line.valid) throw new SyntaxError();
        const value: unknown = JSON.parse(line.text);
        spooled = await this.carriedOnly(value, line.spooled);
        message = parseJSONRPCMessage(value);
      } catch (error) {
        await this.remove(spooled);
        if (!(error instanceof SyntaxError)) this.onerror?.(error instanceof Error ? error : new Error(String(error)));
        continue;
      }
      const scope = spooled.length && isJSONRPCRequest(message) ? this.spool?.scope(message.id, spooled) : undefined;
      const dispatch = (): void => {
        try { this.onmessage?.(message); }
        catch (error) { this.onerror?.(error instanceof Error ? error : new Error(String(error))); }
      };
      if (this.spool === undefined) dispatch();
      else this.spool.within(scope, dispatch);
      if (spooled.length && scope === undefined) await this.remove(spooled);
    }
  }

  async start(): Promise<void> {
    if (this.started) throw new Error(messages.started);
    this.started = true;
    if (this.stdin.readableEnded || this.stdin.destroyed) setImmediate(this.onstdinclose);
    this.stdin.on(events.data, this.ondata);
    this.stdin.on(events.error, this.onstdinerror);
    this.stdin.on(events.end, this.onstdinclose);
    this.stdin.on(events.close, this.onstdinclose);
    this.stdout.on(events.error, this.onstdouterror);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.stdin.off(events.data, this.ondata);
    this.stdin.off(events.error, this.onstdinerror);
    this.stdin.off(events.end, this.onstdinclose);
    this.stdin.off(events.close, this.onstdinclose);
    if (this.stdin.listenerCount(events.data) === 0) this.stdin.pause();
    await this.reader.clear().catch(() => undefined);
    await this.spool?.close().catch(() => undefined);
    this.onclose?.();
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.closed) throw new Error(messages.closed);
    const scope = this.spool?.current();
    if (scope !== undefined && (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) && message.id === scope.request) await this.spool!.settle(scope);
    if (this.closed) throw new Error(messages.closed);
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        this.stdout.off(events.error, finish);
        this.stdout.off(events.drain, drained);
        if (error) reject(error);
        else resolve();
      };
      const drained = (): void => finish();
      this.stdout.once(events.error, finish);
      if (this.stdout.write(JSON.stringify(message) + lineEnd)) finish();
      else if (!settled) this.stdout.once(events.drain, drained);
    });
  }
}
