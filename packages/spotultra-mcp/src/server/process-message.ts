import type { Spool } from "../data/spool.js";
import { serverConfig } from "./config.js";

const { carried } = serverConfig;

function member(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const name of path) current = current !== null && typeof current === "object" && !Array.isArray(current) ? (current as Record<string, unknown>)[name] : undefined;
  return current;
}

export function gatewayMessageProcessor(spool: Spool | undefined, gatewayTool: string) {
  return async (value: unknown, spooled: readonly string[]): Promise<readonly string[]> => {
    if (!spooled.length || spool === undefined) return spooled;
    const candidates = new Set(spooled);
    for (const path of [carried.name, [carried.method_member]]) {
      const named = member(value, path);
      const owner = member(value, path.slice(0, path.length - 1));
      if (typeof named !== "string" || !candidates.has(named) || owner === null || typeof owner !== "object") continue;
      candidates.delete(named);
      (owner as Record<string, unknown>)[path[path.length - 1]!] = await spool.take(named);
    }
    const region = member(value, carried.name) === gatewayTool && member(value, [carried.method_member]) === carried.method ? member(value, carried.arguments) : undefined;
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
  };
}
